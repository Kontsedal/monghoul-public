import { ScanBadge } from '@renderer/results/components/header/scanBadge';
import type { ExplainStats } from '@shared/types';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface PopoverProbeProps {
  content: React.ReactNode;
  children: React.ReactNode;
  minWidth: number;
}

const mocks = vi.hoisted(() => ({
  popovers: [] as PopoverProbeProps[],
  explainStats: [] as ExplainStats[]
}));

vi.mock('@renderer/components/hoverPopover', () => ({
  HoverPopover: (props: PopoverProbeProps) => {
    mocks.popovers.push(props);
    return React.createElement(
      'div',
      { 'data-testid': 'hover-popover' },
      props.children,
      props.content
    );
  }
}));

vi.mock('@renderer/results/components/header/explainPopover', () => ({
  ExplainPopover: ({ stats }: { stats: ExplainStats }) => {
    mocks.explainStats.push(stats);
    return React.createElement('div', { 'data-testid': 'explain-popover' });
  }
}));

const makeStats = (overrides: Partial<ExplainStats> = {}): ExplainStats => ({
  docsExamined: 12,
  keysExamined: 4,
  nReturned: 2,
  executionTimeMs: 3,
  planSummary: 'COLLSCAN',
  ...overrides
});

beforeEach(() => {
  mocks.popovers.length = 0;
  mocks.explainStats.length = 0;
});

describe('ScanBadge', () => {
  it('styles collection, index, and neutral plans and wires explain details', () => {
    const collScan = makeStats();
    const { rerender } = render(<ScanBadge stats={collScan} isSmall={false} />);

    const collBadge = screen.getByText('COLLSCAN').parentElement as HTMLElement;
    expect(collBadge).toHaveClass('px-1.5', 'text-10');
    // The cap is the panel's width at most, so the badge cuts in a narrow header.
    expect(collBadge.style.maxWidth).toBe('min(100%, 180px)');
    expect(collBadge.style.color).toBe('var(--color-error)');
    expect(mocks.popovers.at(-1)?.minWidth).toBe(180);
    expect(mocks.explainStats.at(-1)).toBe(collScan);

    const indexScan = makeStats({ planSummary: 'IXSCAN', indexName: 'email_1' });
    rerender(<ScanBadge stats={indexScan} isSmall={false} />);
    const indexBadge = screen.getByText('IXSCAN').parentElement as HTMLElement;
    expect(indexBadge.style.color).toBe('var(--color-success)');
    expect(screen.getByText('email_1')).toHaveClass('truncate');
    expect(mocks.explainStats.at(-1)).toBe(indexScan);

    rerender(<ScanBadge stats={indexScan} isSmall />);
    const smallBadge = screen.getByText('IXSCAN').parentElement as HTMLElement;
    expect(smallBadge).toHaveClass('px-1', 'text-9');
    expect(smallBadge.style.maxWidth).toBe('min(100%, 100px)');
    expect(screen.queryByText('email_1')).not.toBeInTheDocument();

    rerender(<ScanBadge stats={makeStats({ planSummary: 'FETCH' })} isSmall={false} />);
    const neutralBadge = screen.getByText('FETCH').parentElement as HTMLElement;
    expect(neutralBadge.style.color).toBe('var(--color-foreground-secondary)');
  });

  it('a PostgreSQL Seq Scan is neutral, a filtered one cautions, an index scan is neutral', () => {
    const { rerender } = render(
      <ScanBadge stats={makeStats({ planSummary: 'Seq Scan' })} isSmall={false} />
    );
    const seqBadge = () => screen.getByText('Seq Scan').parentElement as HTMLElement;
    expect(seqBadge().style.color).toBe('var(--color-foreground-secondary)');
    rerender(
      <ScanBadge
        stats={makeStats({ planSummary: 'Seq Scan', filteredScan: true })}
        isSmall={false}
      />
    );
    expect(seqBadge().style.color).toBe('var(--color-warning)');
    for (const scan of ['Index Scan', 'Index Only Scan', 'Bitmap Index Scan']) {
      rerender(
        <ScanBadge
          stats={makeStats({ planSummary: scan, indexName: 'orders_pkey' })}
          isSmall={false}
        />
      );
      // A PostgreSQL index scan is neutral: its kind is no state.
      expect((screen.getByText(scan).parentElement as HTMLElement).style.color).toBe(
        'var(--color-foreground-secondary)'
      );
      expect(screen.getByText('orders_pkey')).toBeInTheDocument();
    }
  });

  it('omits an index label when an index scan has no name', () => {
    render(<ScanBadge stats={makeStats({ planSummary: 'IXSCAN' })} isSmall={false} />);

    expect(screen.getByText('IXSCAN')).toBeInTheDocument();
    expect(screen.getByTestId('hover-popover')).toContainElement(
      screen.getByTestId('explain-popover')
    );
    expect(screen.queryByText('email_1')).not.toBeInTheDocument();
  });
});
