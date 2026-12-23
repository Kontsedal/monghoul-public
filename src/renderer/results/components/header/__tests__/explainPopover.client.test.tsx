import { ExplainPopover } from '@renderer/results/components/header/explainPopover';
import type { ExplainStats } from '@shared/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

/**
 * The number as the view renders it: HOST-locale `toLocaleString()`, with the grouping
 * whitespace folded to a plain space the way testing-library's normalizer folds the DOM's.
 * Hardcoding en-US commas fails on any machine whose ICU locale groups differently.
 */
const grouped = (n: number): string => n.toLocaleString().replace(/[\u00A0\u202F]/g, ' ');

const makeStats = (overrides: Partial<ExplainStats> = {}): ExplainStats => ({
  docsExamined: 12500,
  keysExamined: 0,
  nReturned: 250,
  executionTimeMs: 12,
  planSummary: 'COLLSCAN',
  ...overrides
});

describe('ExplainPopover', () => {
  it('renders a collection scan without optional index statistics', () => {
    render(<ExplainPopover stats={makeStats()} />);

    expect(screen.getByText('Execution plan')).toBeInTheDocument();
    expect(screen.getByText('Plan').parentElement).toHaveTextContent('COLLSCAN');
    expect(screen.getByText('COLLSCAN')).toHaveClass('font-medium');
    expect(screen.queryByText('Index')).not.toBeInTheDocument();
    expect(screen.queryByText('Keys examined')).not.toBeInTheDocument();
    expect(screen.getByText('Docs scanned').parentElement).toHaveTextContent(grouped(12500));
    expect(screen.getByText('Returned').parentElement).toHaveTextContent('250');
  });

  it('renders an index scan, its index name, and formatted key counts', () => {
    render(
      <ExplainPopover
        stats={makeStats({
          planSummary: 'IXSCAN',
          indexName: 'email_1',
          keysExamined: 9876,
          docsExamined: 1200,
          nReturned: 1
        })}
      />
    );

    expect(screen.getByText('Plan').parentElement).toHaveTextContent('IXSCAN');
    expect(screen.getByText('Index').parentElement).toHaveTextContent('email_1');
    expect(screen.getByText('Keys examined').parentElement).toHaveTextContent(grouped(9876));
    expect(screen.getByText('Docs scanned').parentElement).toHaveTextContent(grouped(1200));
    expect(screen.getByText('Returned').parentElement).toHaveTextContent('1');
  });
});

describe('ExplainPopover of a PostgreSQL plan', () => {
  it('shows the estimate and no counts, and a Seq Scan in the neutral colour', () => {
    render(
      <ExplainPopover
        stats={makeStats({ planSummary: 'Seq Scan', estimate: { rows: 2040, cost: 38.5 } })}
      />
    );
    expect(screen.getByText('Est. rows').parentElement).toHaveTextContent(grouped(2040));
    expect(screen.getByText('Est. cost').parentElement).toHaveTextContent(grouped(38.5));
    expect(screen.getByText('Docs scanned').closest('[hidden]')).not.toBeNull();
    expect(screen.getByText('Seq Scan').style.color).toBe('var(--color-foreground-secondary)');
    expect(screen.queryByText('Exec time')).toBeNull();
  });

  it('with ANALYZE: the returned rows and the time before the estimate; a filtered scan cautions', () => {
    render(
      <ExplainPopover
        stats={makeStats({
          planSummary: 'Seq Scan',
          nReturned: 1932,
          estimate: { rows: 2180, cost: 418.2 },
          actual: { rows: 1932, timeMs: 10.39 },
          filteredScan: true
        })}
      />
    );
    const shown = screen
      .getAllByText(/^(Returned|Exec time|Est\. rows|Est\. cost)$/)
      .filter((el) => el.closest('[hidden]') === null);
    expect(shown.map((el) => el.textContent)).toEqual([
      'Returned',
      'Exec time',
      'Est. rows',
      'Est. cost'
    ]);
    const values = [grouped(1932), `${grouped(10.39)} ms`, grouped(2180), grouped(418.2)];
    shown.forEach((el, i) => {
      expect(el.parentElement).toHaveTextContent(values[i]!);
    });
    expect(screen.getByText('Seq Scan').style.color).toBe('var(--color-warning)');
  });

  it('a ClickHouse plan shows only the parts its estimate has', () => {
    const { unmount } = render(
      <ExplainPopover
        stats={makeStats({
          planSummary: 'ReadFromMergeTree',
          estimate: { rows: 34816, marks: 34 }
        })}
      />
    );
    expect(screen.getByText('Est. rows').parentElement).toHaveTextContent(grouped(34816));
    expect(screen.getByText('Est. granules').parentElement).toHaveTextContent('34');
    expect(screen.queryByText('Est. cost')).toBeNull();
    unmount();
    // No estimate from the server: no estimate part, and no 0.
    render(
      <ExplainPopover stats={makeStats({ planSummary: 'ReadFromMergeTree', estimate: {} })} />
    );
    expect(screen.queryByText('Est. rows')).toBeNull();
    expect(screen.queryByText('Est. cost')).toBeNull();
  });

  it("MongoDB's COLLSCAN keeps the error colour", () => {
    render(<ExplainPopover stats={makeStats()} />);
    expect(screen.getByText('COLLSCAN').style.color).toBe('var(--color-error)');
  });
});
