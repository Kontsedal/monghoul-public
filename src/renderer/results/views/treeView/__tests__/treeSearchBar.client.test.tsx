import {
  TreeSearchBar,
  type TreeSearchBarProps
} from '@renderer/results/views/treeView/treeSearchBar';
import { fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

const baseProps = (): TreeSearchBarProps => ({
  searchInputRef: createRef<HTMLInputElement>(),
  searchInput: '',
  onSearchInput: vi.fn(),
  onFlushSearch: vi.fn(),
  onToggleSearch: vi.fn(),
  highlightTerm: '',
  matchCount: 0,
  otherPageMatches: 0,
  currentMatchIndex: -1,
  navigateToMatch: vi.fn()
});

describe('TreeSearchBar', () => {
  it('renders the search input', () => {
    render(<TreeSearchBar {...baseProps()} />);
    expect(screen.getByTestId('result-search-input')).toBeInTheDocument();
  });

  it('calls onSearchInput as the user types', () => {
    const p = baseProps();
    render(<TreeSearchBar {...p} />);
    fireEvent.change(screen.getByTestId('result-search-input'), { target: { value: 'ab' } });
    expect(p.onSearchInput).toHaveBeenCalledWith('ab');
  });

  it('a page with no match names the documents that match on other pages, and keeps its buttons', () => {
    const p = baseProps();
    render(<TreeSearchBar {...p} highlightTerm="x" otherPageMatches={4} />);
    const count = screen.getByTestId('tree-search-count');
    expect(count).toHaveTextContent('4 elsewhere');
    expect(count).toHaveAttribute('title', 'None on this page. 4 documents on other pages.');
    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(p.navigateToMatch).toHaveBeenCalledWith('next');
  });

  it('says Searching while the index builds, not No matches, and shows no arrows', () => {
    render(<TreeSearchBar {...baseProps()} highlightTerm="x" otherPageMatches={null} />);
    expect(screen.getByTestId('tree-search-count')).toHaveTextContent('Searching…');
    expect(screen.queryByTitle('Next match (Enter)')).toBeNull();
  });

  it('a page with matches keeps its count and names the other pages in the title', () => {
    render(
      <TreeSearchBar
        {...baseProps()}
        highlightTerm="x"
        matchCount={2}
        currentMatchIndex={0}
        otherPageMatches={1}
      />
    );
    const count = screen.getByTestId('tree-search-count');
    expect(count).toHaveTextContent('1/2');
    expect(count).toHaveAttribute('title', 'This page. 1 document on other pages.');
  });

  it('shows the match counter when there are matches', () => {
    render(
      <TreeSearchBar {...baseProps()} highlightTerm="x" matchCount={3} currentMatchIndex={0} />
    );
    expect(screen.getByText('1/3')).toBeInTheDocument();
  });

  it('shows "No matches" when the term matches nothing', () => {
    render(<TreeSearchBar {...baseProps()} highlightTerm="x" matchCount={0} />);
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('navigates to the next match', () => {
    const p = { ...baseProps(), highlightTerm: 'x', matchCount: 3, currentMatchIndex: 0 };
    render(<TreeSearchBar {...p} />);
    fireEvent.click(screen.getByTitle('Next match (Enter)'));
    expect(p.navigateToMatch).toHaveBeenCalledWith('next');
  });

  it('closes via the close button', () => {
    const p = baseProps();
    render(<TreeSearchBar {...p} />);
    // With no matches, the close button is the only button rendered.
    fireEvent.click(screen.getByRole('button'));
    expect(p.onToggleSearch).toHaveBeenCalled();
  });
});
