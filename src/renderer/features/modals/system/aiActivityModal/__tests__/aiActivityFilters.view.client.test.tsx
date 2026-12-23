/**
 * The AI Activity window's count line. The window shows its list while the count loads or after
 * it fails, so the line must not read "0 entries" before the count is known.
 */
import { AiActivityFilters } from '@renderer/features/modals/system/aiActivityModal/aiActivityList.view';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/** The fields `AiActivityFilters` reads, with the count under test. */
function aiWith(totalCount: number | undefined): LogsAi {
  return {
    filters: {
      searchInput: '',
      setSearchInput: vi.fn(),
      toolFilter: 'all',
      outcomeFilter: 'all',
      riskFilter: 'all',
      connectionFilter: 'all',
      clientFilter: 'all',
      timeRangeFilter: 'all',
      handleToolChange: vi.fn(),
      handleOutcomeChange: vi.fn(),
      handleRiskChange: vi.fn(),
      handleConnectionChange: vi.fn(),
      handleClientChange: vi.fn(),
      handleTimeRangeChange: vi.fn(),
      hasActiveFilters: false,
      activeFilterCount: 0,
      resetFilters: vi.fn()
    },
    options: {
      toolOptions: [],
      outcomeOptions: [],
      riskOptions: [],
      connectionOptions: [],
      clientOptions: [],
      timeRangeOptions: []
    },
    list: { totalCount },
    actions: { handleClearActivity: vi.fn(), isClearActivityPending: false },
    storageSize: undefined
  } as unknown as LogsAi;
}

describe('the AI Activity count line', () => {
  it('shows no count while the count is unknown', () => {
    render(<AiActivityFilters ai={aiWith(undefined)} />);
    expect(screen.queryByTestId('ai-activity-count')).toBeNull();
    expect(screen.queryByText(/entries/)).toBeNull();
  });

  it('shows the count once it arrives, zero included', () => {
    const { rerender } = render(<AiActivityFilters ai={aiWith(0)} />);
    expect(screen.getByTestId('ai-activity-count')).toHaveTextContent('0 entries');

    rerender(<AiActivityFilters ai={aiWith(1)} />);
    expect(screen.getByTestId('ai-activity-count')).toHaveTextContent('1 entry');
  });
});
