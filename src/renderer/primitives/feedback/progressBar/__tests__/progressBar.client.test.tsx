import { ProgressBar } from '@renderer/primitives/feedback/progressBar/index';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('ProgressBar', () => {
  it('renders the description and rounded percentage', () => {
    render(<ProgressBar progress={42.6} description="Exporting" />);
    expect(screen.getByText('Exporting')).toBeInTheDocument();
    expect(screen.getByText('43%')).toBeInTheDocument();
  });

  it('falls back to a default description', () => {
    render(<ProgressBar progress={0} />);
    expect(screen.getByText('Processing...')).toBeInTheDocument();
  });

  it('clamps the percentage to 0..100', () => {
    const { rerender } = render(<ProgressBar progress={150} />);
    expect(screen.getByText('100%')).toBeInTheDocument();
    rerender(<ProgressBar progress={-20} />);
    expect(screen.getByText('0%')).toBeInTheDocument();
  });

  // No `success`: it resolved to `--color-success` while `primary` resolves to `--color-primary`,
  // which IS the brand green in every built-in theme — so the two rendered as near-identical
  // greens and nothing outside its own story ever asked for it.
  it.each(['primary', 'warning', 'info'] as const)('renders the %s variant', (variant) => {
    render(<ProgressBar progress={50} variant={variant} description="d" />);
    expect(screen.getByText('50%')).toBeInTheDocument();
  });
});
