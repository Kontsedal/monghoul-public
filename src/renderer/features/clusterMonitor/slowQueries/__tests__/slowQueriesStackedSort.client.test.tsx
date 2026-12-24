import { StackedSort } from '@renderer/features/clusterMonitor/slowQueries/slowQueriesStackedSort';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * A stacked list has no header, so the toolbar says its order, "by Duration" with the header's
 * arrow, and a small Select changes it.
 */
const OPTIONS = [
  { key: 'namespace', label: 'Collection' },
  { key: 'duration', label: 'Duration' },
  { key: 'duration', label: 'Duration bar' }
] as const;

describe('StackedSort', () => {
  it('says the sort column and its direction', () => {
    render(
      <StackedSort options={OPTIONS} sort={{ key: 'duration', dir: 'desc' }} onSort={vi.fn()} />
    );
    expect(screen.getByTestId('stacked-sort')).toHaveTextContent('by');
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent('Duration');
    expect(
      screen.getByRole('button', { name: 'Descending. Reverse the order' })
    ).toBeInTheDocument();
  });

  it('sorts by a new column, offers each key once, and ignores the chosen one', () => {
    const onSort = vi.fn();
    render(
      <StackedSort options={OPTIONS} sort={{ key: 'duration', dir: 'asc' }} onSort={onSort} />
    );
    expect(
      screen.getByRole('button', { name: 'Ascending. Reverse the order' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
    expect(screen.getAllByRole('option')).toHaveLength(2);
    fireEvent.click(screen.getByRole('option', { name: 'Collection' }));
    expect(onSort).toHaveBeenCalledWith('namespace');

    onSort.mockClear();
    fireEvent.click(screen.getByRole('combobox', { name: 'Sort by' }));
    fireEvent.click(screen.getByRole('option', { name: 'Duration' }));
    expect(onSort).not.toHaveBeenCalled();
  });

  it('reverses the order when its arrow is clicked, in both directions', () => {
    const onSort = vi.fn();
    const { rerender } = render(
      <StackedSort options={OPTIONS} sort={{ key: 'duration', dir: 'desc' }} onSort={onSort} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Descending. Reverse the order' }));
    expect(onSort).toHaveBeenLastCalledWith('duration');
    rerender(
      <StackedSort options={OPTIONS} sort={{ key: 'duration', dir: 'asc' }} onSort={onSort} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ascending. Reverse the order' }));
    expect(onSort).toHaveBeenCalledTimes(2);
  });
});
