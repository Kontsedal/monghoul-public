import type { RedisBrowserBridge } from '@renderer/features/redis/browser/redisBrowser.bridge';
import {
  RedisFilterBar,
  RedisFindBar,
  RedisListHead
} from '@renderer/features/redis/browser/redisFilterBar';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The filter bar's Export keys button: it runs the controller's action and it is off while a scan
 * runs. Its label hides below 480 px as the bar's other labels do.
 */

function bridge(overrides: Partial<RedisBrowserBridge> = {}): RedisBrowserBridge {
  return {
    database: 3,
    pattern: 'user:*',
    patternError: null,
    typeFilter: '',
    typeError: null,
    scanning: false,
    stopping: false,
    listMode: 'list',
    separator: ':',
    exportKeys: vi.fn(),
    setPattern: vi.fn(),
    setTypeFilter: vi.fn(),
    startScan: vi.fn(),
    stop: vi.fn(),
    setListMode: vi.fn(),
    setSeparator: vi.fn(),
    ...overrides
  } as unknown as RedisBrowserBridge;
}

describe('the filter bar Export keys button', () => {
  it('runs the export action, and its label hides below 480 px', () => {
    const c = bridge();
    render(<RedisFilterBar c={c} />);
    const button = screen.getByRole('button', { name: 'Export keys' });
    expect(button).toHaveAttribute('title', expect.stringContaining('db3'));
    expect(button.querySelector('span')).toHaveClass('@max-[480px]:hidden');
    fireEvent.click(button);
    expect(c.exportKeys).toHaveBeenCalledOnce();
  });

  it('is off while a scan runs', () => {
    render(<RedisFilterBar c={bridge({ scanning: true })} />);
    expect(screen.getByRole('button', { name: 'Export keys' })).toBeDisabled();
  });
});

describe('the filter bar and the list head (UI redesign)', () => {
  it('names the pattern field Scan pattern, with a visible label, and shows the source', () => {
    render(<RedisFilterBar c={bridge({ profileName: 'Local', readOnly: true })} />);
    const field = screen.getByRole('textbox', { name: 'Scan pattern' });
    expect(field).toHaveValue('user:*');
    expect(screen.getByText('Scan pattern', { selector: 'label' })).toBeTruthy();
    expect(screen.getByTestId('redis-browser-source').textContent).toBe('Local · db3 · Read-only');
  });

  it('draws Go to key only with its prop, and the button toggles the row', () => {
    const { unmount } = render(<RedisFilterBar c={bridge()} />);
    expect(screen.queryByTestId('redis-goto-button')).toBeNull();
    unmount();
    const onToggle = vi.fn();
    render(<RedisFilterBar c={bridge()} goTo={{ open: true, onToggle }} />);
    const button = screen.getByTestId('redis-goto-button');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('keeps the list switch and Filter loaded keys out of the filter bar', () => {
    render(<RedisFilterBar c={bridge()} />);
    expect(screen.queryByRole('textbox', { name: 'Filter loaded keys' })).toBeNull();
    expect(screen.queryByTestId('redis-list-mode-grouped')).toBeNull();
  });

  it('holds Filter loaded keys and the List or Grouped switch in the list head', () => {
    const c = bridge({ filterText: 'ab', setFilter: vi.fn() });
    render(<RedisListHead c={c} />);
    const filter = screen.getByRole('textbox', { name: 'Filter loaded keys' });
    expect(filter).toHaveValue('ab');
    fireEvent.change(filter, { target: { value: 'abc' } });
    expect(c.setFilter).toHaveBeenCalledWith('abc');
    fireEvent.click(screen.getByTestId('redis-list-mode-grouped'));
    expect(c.setListMode).toHaveBeenCalledWith('grouped');
  });

  it('shows the Go to key row only, and its close button and Escape call onClose', () => {
    const onClose = vi.fn();
    render(<RedisFindBar c={bridge({ goToKey: vi.fn(), goToError: null })} onClose={onClose} />);
    expect(screen.queryByTestId('redis-filter-bar')).toBeNull();
    fireEvent.click(screen.getByTestId('redis-goto-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByTestId('redis-goto-input'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('draws no close button when it has no onClose', () => {
    render(<RedisFindBar c={bridge({ goToKey: vi.fn(), goToError: null })} />);
    expect(screen.queryByTestId('redis-goto-close')).toBeNull();
  });
});
