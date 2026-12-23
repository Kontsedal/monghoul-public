import { MetricRow } from '@renderer/results/views/explainView/components/metricRow';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/components/infoTip', () => ({
  /*
   * The real `InfoTip` wraps the words it explains, so the double renders `children` as well as
   * `text`. `text` stays on the node so the assertions below can read the tip's content with
   * `toHaveTextContent`.
   */
  InfoTip: ({ text, children }: { text: string; children?: React.ReactNode }) =>
    React.createElement('span', { 'data-testid': 'info-tip', title: text }, children ?? text)
}));

const styleOf = (el: Element | null) => el?.getAttribute('style') ?? '';

describe('MetricRow', () => {
  it('pairs a label with its value, with no rule under the row and no colour on the value', () => {
    const { container, rerender } = render(<MetricRow label="Keys examined" value={12} />);
    expect(screen.getByText('Keys examined')).toBeInTheDocument();
    expect(styleOf(screen.getByText('12'))).toContain('var(--color-foreground)');
    expect(screen.queryByTestId('info-tip')).toBeNull();
    // No rule under every row, and the value stacks under its label under 300px.
    expect(container.firstElementChild?.className).not.toMatch(/border/);
    expect(container.firstElementChild?.className).toContain('@[300px]:flex-row');

    rerender(<MetricRow label="Keys examined" value={12} tooltip="Index keys read" />);
    expect(screen.getByTestId('info-tip')).toHaveAttribute('title', 'Index keys read');
  });
});
