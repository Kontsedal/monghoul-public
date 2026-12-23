import {
  fetchOptions,
  ORDER_NOTE,
  ResultWindowBar,
  type ResultWindowPager,
  windowText
} from '@renderer/results/components/header/resultWindowBar';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** The window bar of a SQL read. */

const pager = (patch: Partial<ResultWindowPager> = {}): ResultWindowPager => ({
  start: 1001,
  end: 2000,
  hasPrevious: true,
  hasNext: true,
  rowsPerFetch: 1000,
  rowsPerFetchOptions: [1000, 5000, 10000],
  onPrevious: vi.fn(),
  onNext: vi.fn(),
  onRowsPerFetch: vi.fn(),
  ...patch
});

describe('windowText', () => {
  it('names the rows, and says when more follow', () => {
    expect(windowText({ start: 1, end: 1000, hasNext: true })).toBe(
      'Rows 1 to 1,000, more available'
    );
    expect(windowText({ start: 24001, end: 25000, hasNext: false })).toBe('Rows 24,001 to 25,000');
    // A window past the end holds no row.
    expect(windowText({ start: 30001, end: 30000, hasNext: false })).toBe(
      'No rows from row 30,001'
    );
  });
});

describe('Count rows in the bar', () => {
  it('offers Count rows until counted, then says of N in place of more available', () => {
    const one = pager({ onCount: vi.fn() });
    const { rerender } = render(<ResultWindowBar pager={one} isSmall={false} />);
    fireEvent.click(screen.getByTestId('result-window-count'));
    expect(one.onCount).toHaveBeenCalled();
    rerender(
      <ResultWindowBar pager={pager({ onCount: vi.fn(), counting: true })} isSmall={false} />
    );
    expect(screen.getByTestId('result-window-count')).toHaveTextContent('Counting…');
    expect(screen.getByTestId('result-window-count')).toBeDisabled();
    rerender(
      <ResultWindowBar pager={pager({ onCount: vi.fn(), total: '48210' })} isSmall={false} />
    );
    // The button stays, so the Select keeps its place.
    expect(screen.getByTestId('result-window-count')).toHaveTextContent('Count again');
    expect(screen.getByTestId('result-window-text')).toHaveTextContent(
      'Rows 1,001 to 2,000 of 48,210'
    );
  });

  it('says when it counted, and leaves out a count below the window', () => {
    const at = new Date(2026, 10, 5, 14, 2).toISOString();
    const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(
      windowText({ start: 1001, end: 2000, hasNext: true, total: '48210', countedAt: at })
    ).toBe(`Rows 1,001 to 2,000 of 48,210 (counted ${time})`);
    // The data changed since the count: 1,500 rows cannot hold row 2,000.
    expect(windowText({ start: 1001, end: 2000, hasNext: true, total: '1500' })).toBe(
      'Rows 1,001 to 2,000, more available'
    );
  });
});

describe('the bar at narrow widths and odd caps', () => {
  it('offers the window size a profile set, between the usual ones', () => {
    expect(fetchOptions([1000, 5000, 10000], 2000)).toEqual([1000, 2000, 5000, 10000]);
    expect(fetchOptions([1000, 5000, 10000], 5000)).toEqual([1000, 5000, 10000]);
  });

  it('uses short labels when small, with the full name in the title', () => {
    render(<ResultWindowBar pager={pager({ onCount: vi.fn() })} isSmall={true} />);
    expect(screen.getByTestId('result-window-previous')).toHaveTextContent('Previous');
    expect(screen.getByTestId('result-window-previous')).toHaveAttribute('title', 'Previous rows');
    expect(screen.getByTestId('result-window-next')).toHaveTextContent(/^Next$/);
    expect(screen.getByTestId('result-window-count')).toHaveTextContent(/^Count$/);
  });

  it('the text title says rows can move between windows', () => {
    render(<ResultWindowBar pager={pager()} isSmall={false} />);
    expect(screen.getByTestId('result-window-text').getAttribute('title')).toContain(ORDER_NOTE);
  });
});

describe('ResultWindowBar', () => {
  it('turns Previous rows off on the first window and Next rows off on the last', () => {
    const { rerender } = render(
      <ResultWindowBar pager={pager({ hasPrevious: false })} isSmall={false} />
    );
    expect(screen.getByTestId('result-window-previous')).toBeDisabled();
    expect(screen.getByTestId('result-window-next')).toBeEnabled();
    rerender(<ResultWindowBar pager={pager({ hasNext: false })} isSmall={false} />);
    expect(screen.getByTestId('result-window-next')).toBeDisabled();
    expect(screen.getByTestId('result-window-previous')).toBeEnabled();
  });

  it('asks for the windows, and every button waits while a read is on its way', () => {
    const one = pager();
    const { rerender } = render(<ResultWindowBar pager={one} isSmall={false} />);
    fireEvent.click(screen.getByTestId('result-window-next'));
    fireEvent.click(screen.getByTestId('result-window-previous'));
    expect(one.onNext).toHaveBeenCalledTimes(1);
    expect(one.onPrevious).toHaveBeenCalledTimes(1);
    rerender(<ResultWindowBar pager={pager({ disabled: true })} isSmall={false} />);
    expect(screen.getByTestId('result-window-next')).toBeDisabled();
    expect(screen.getByTestId('result-window-previous')).toBeDisabled();
  });
});

describe('the focus after a window read (keyboard)', () => {
  /** What a read does to the bar: it unmounts with its focused control, and mounts again. */
  const remount = (patch: Partial<ResultWindowPager>) => {
    const first = render(<ResultWindowBar pager={pager()} isSmall={false} />);
    screen.getByTestId('result-window-next').focus();
    first.unmount();
    expect(document.activeElement).toBe(document.body);
    return render(<ResultWindowBar pager={pager(patch)} isSmall={false} />);
  };

  it('puts the focus back on the button the read started from', () => {
    remount({ takeFocus: () => 'next' });
    expect(screen.getByTestId('result-window-next')).toHaveFocus();
  });

  it('puts it on the Previous button when the read reached the last window', () => {
    remount({ hasNext: false, takeFocus: () => 'next' });
    expect(screen.getByTestId('result-window-next')).toBeDisabled();
    expect(screen.getByTestId('result-window-previous')).toHaveFocus();
  });

  it('puts it on the Next button when the read reached the first window', () => {
    remount({ hasPrevious: false, takeFocus: () => 'previous' });
    expect(screen.getByTestId('result-window-previous')).toBeDisabled();
    expect(screen.getByTestId('result-window-next')).toHaveFocus();
  });

  it('puts it on Rows per fetch after that choice', () => {
    remount({ takeFocus: () => 'rowsPerFetch' });
    expect(screen.getByRole('combobox', { name: 'Rows per fetch' })).toHaveFocus();
  });

  it('moves nothing when no read asked for it', () => {
    remount({ takeFocus: () => null });
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the focus where the user moved it during the read', () => {
    const outside = document.createElement('input');
    document.body.append(outside);
    const first = render(<ResultWindowBar pager={pager()} isSmall={false} />);
    screen.getByTestId('result-window-next').focus();
    first.unmount();
    outside.focus();
    const take = vi.fn(() => 'next' as const);
    render(<ResultWindowBar pager={pager({ takeFocus: take })} isSmall={false} />);
    expect(outside).toHaveFocus();
    // The intent is used up either way, so a later mount does not take the focus.
    expect(take).toHaveBeenCalledTimes(1);
    outside.remove();
  });

  it('restores the focus when it is still inside the result area', () => {
    const inside = document.createElement('button');
    const area = document.createElement('div');
    area.setAttribute('data-testid', 'provider-result-area');
    area.append(inside);
    document.body.append(area);
    inside.focus();
    render(<ResultWindowBar pager={pager({ takeFocus: () => 'next' })} isSmall={false} />, {
      container: area.appendChild(document.createElement('div'))
    });
    expect(screen.getByTestId('result-window-next')).toHaveFocus();
    area.remove();
  });

  it('asks once per mount, not on every render', () => {
    const take = vi.fn(() => null);
    const { rerender } = render(
      <ResultWindowBar pager={pager({ takeFocus: take })} isSmall={false} />
    );
    rerender(
      <ResultWindowBar pager={pager({ takeFocus: take, rowsPerFetch: 5000 })} isSmall={false} />
    );
    expect(take).toHaveBeenCalledTimes(1);
  });
});
