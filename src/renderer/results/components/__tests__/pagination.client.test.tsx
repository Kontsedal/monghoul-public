import { Pagination } from '@renderer/results/components/pagination';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

function renderPagination(overrides: Partial<React.ComponentProps<typeof Pagination>> = {}) {
  const props: React.ComponentProps<typeof Pagination> = {
    currentPage: 2,
    totalPages: 5,
    pageSize: 25,
    totalItems: 113,
    onPageChange: vi.fn(),
    onPageSizeChange: vi.fn(),
    ...overrides
  };
  return { ...render(<Pagination {...props} />), props };
}

describe('Pagination', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the current range and navigates between pages', () => {
    const { props, rerender } = renderPagination();

    expect(screen.getByTestId('pagination-info')).toHaveTextContent('26–50of113');
    fireEvent.click(screen.getByTestId('pagination-prev'));
    fireEvent.click(screen.getByTestId('pagination-next'));
    expect(props.onPageChange).toHaveBeenNthCalledWith(1, 1);
    expect(props.onPageChange).toHaveBeenNthCalledWith(2, 3);

    rerender(<Pagination {...props} currentPage={1} />);
    expect(screen.getByTestId('pagination-prev')).toBeDisabled();
    rerender(<Pagination {...props} currentPage={5} />);
    expect(screen.getByTestId('pagination-next')).toBeDisabled();
  });

  it('hides paging controls for one page and page-size editing in compact mode', () => {
    const { rerender, props } = renderPagination({ totalPages: 1, totalItems: 7 });
    expect(screen.queryByTestId('pagination-prev')).toBeNull();
    expect(screen.getByTitle('Change page size')).toBeInTheDocument();

    rerender(<Pagination {...props} isSmall />);
    expect(screen.queryByTitle('Change page size')).toBeNull();
    expect(screen.getByTestId('pagination')).toHaveClass('px-2');
  });

  it('jumps to a valid page and ignores invalid or cancelled edits', () => {
    const { props } = renderPagination();
    fireEvent.click(screen.getByTestId('pagination-page-input'));
    const input = screen.getByRole('textbox', { name: 'Page number' });
    fireEvent.change(input, { target: { value: 'page 4' } });
    expect(input).toHaveValue('4');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onPageChange).toHaveBeenCalledWith(4);

    fireEvent.click(screen.getByTestId('pagination-page-input'));
    const invalid = screen.getByRole('textbox', { name: 'Page number' });
    fireEvent.change(invalid, { target: { value: '99' } });
    fireEvent.blur(invalid);
    expect(props.onPageChange).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('pagination-page-input'));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Page number' }), { key: 'Escape' });
    expect(screen.getByTestId('pagination-page-input')).toHaveTextContent('2/5');
  });

  it('selects a page-size preset and accepts a valid custom size', () => {
    const { props } = renderPagination();
    fireEvent.mouseEnter(screen.getByTitle('Change page size'));
    fireEvent.mouseLeave(screen.getByTitle('Change page size'));
    fireEvent.click(screen.getByTitle('Change page size'));
    fireEvent.mouseDown(screen.getByRole('button', { name: '100' }));
    expect(props.onPageSizeChange).toHaveBeenCalledWith(100);

    fireEvent.click(screen.getByTitle('Change page size'));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '75 rows' } });
    expect(input).toHaveValue('75');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onPageSizeChange).toHaveBeenCalledWith(75);
  });

  /**
   * A typed size may pass the largest preset, up to the 10,000 that the routes save. A number
   * over that is clamped, not reverted: a silent revert reads as a field that ignored the input.
   */
  it('takes a typed size over the largest preset, and clamps one over 10,000', () => {
    const { props } = renderPagination();
    fireEvent.click(screen.getByTitle('Change page size'));
    const input = screen.getByRole('textbox', { name: 'Documents per page (1 to 10,000)' });
    fireEvent.change(input, { target: { value: '2500' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onPageSizeChange).toHaveBeenLastCalledWith(2500);
    fireEvent.click(screen.getByTitle('Change page size'));
    const again = screen.getByRole('textbox', { name: 'Documents per page (1 to 10,000)' });
    fireEvent.change(again, { target: { value: '10000' } });
    fireEvent.keyDown(again, { key: 'Enter' });
    expect(props.onPageSizeChange).toHaveBeenLastCalledWith(10_000);
    fireEvent.click(screen.getByTitle('Change page size'));
    const over = screen.getByRole('textbox', { name: 'Documents per page (1 to 10,000)' });
    fireEvent.change(over, { target: { value: '99999' } });
    fireEvent.keyDown(over, { key: 'Enter' });
    expect(props.onPageSizeChange).toHaveBeenLastCalledWith(10_000);
  });

  it('reverts invalid custom sizes and closes on Escape or outside click', () => {
    vi.useFakeTimers();
    const { props } = renderPagination();
    fireEvent.click(screen.getByTitle('Change page size'));
    let input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onPageSizeChange).not.toHaveBeenCalled();
    expect(screen.getByTitle('Change page size')).toHaveTextContent('25/page');

    fireEvent.click(screen.getByTitle('Change page size'));
    input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();

    fireEvent.click(screen.getByTitle('Change page size'));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('textbox')).toBeNull();

    fireEvent.click(screen.getByTitle('Change page size'));
    input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '40' } });
    const activeElement = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(document.body);
    fireEvent.blur(input);
    act(() => vi.advanceTimersByTime(150));
    expect(props.onPageSizeChange).toHaveBeenCalledWith(40);
    activeElement.mockRestore();
  });

  it('says "loaded" with more rows and no total; with neither prop the readout is as before', () => {
    const { rerender, props } = renderPagination({ totalPages: 1, totalItems: 4, currentPage: 1 });
    expect(screen.getByTestId('pagination-info')).toHaveTextContent(/^1–4of4$/);
    rerender(<Pagination {...props} hasMore />);
    expect(screen.getByTestId('pagination-info')).toHaveTextContent(/^1–4of4loaded$/);
  });

  it('a total counts against the source and drops "loaded"', () => {
    renderPagination({
      totalPages: 1,
      totalItems: 4,
      currentPage: 1,
      hasMore: true,
      total: { count: 600, noun: 'fields' }
    });
    expect(screen.getByTestId('pagination-info')).toHaveTextContent(/^1–4of600fields$/);
    expect(screen.getByTestId('pagination-info').textContent).not.toContain('loaded');
  });

  it('draws the trailing part after the readout', () => {
    renderPagination({ trailing: <span data-testid="tail">Load more</span> });
    const info = screen.getByTestId('pagination-info');
    expect(info.nextElementSibling).toBe(screen.getByTestId('tail'));
  });
});
