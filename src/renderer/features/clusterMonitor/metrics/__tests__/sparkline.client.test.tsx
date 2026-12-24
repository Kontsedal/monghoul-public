import {
  Sparkline,
  sparkBreaks,
  sparkLabel,
  sparkPositions
} from '@renderer/features/clusterMonitor/metrics/sparkline';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('Sparkline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders an empty sized placeholder without enough points', () => {
    const { container, rerender } = render(<Sparkline data={[]} width={120} height={30} />);
    expect(container.firstElementChild).toHaveStyle({ width: '120px', height: '30px' });
    expect(screen.queryByRole('img')).toBeNull();

    rerender(<Sparkline data={[7]} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('draws one unfilled line for changing and flat data', () => {
    const { container, rerender } = render(
      <Sparkline data={[1, 4, 2]} width={100} height={30} color="#ff0000" />
    );
    expect(screen.getByRole('img', { name: 'Trend: latest 2, low 1, high 4' })).toBeInTheDocument();
    // The line only. An area under it would be scaled from the series minimum, so it would draw a
    // quantity that does not exist.
    const paths = container.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toHaveAttribute('fill', 'none');
    expect(paths[0]).toHaveAttribute('stroke', '#ff0000');
    expect(paths[0]!.getAttribute('d')).toContain('L');
    expect(paths[0]!.getAttribute('d')).not.toContain('Z');

    rerender(<Sparkline data={[5, 5, 5]} />);
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(container.querySelectorAll('path')).toHaveLength(1);
  });

  it('places points by time, not by index', () => {
    // Three samples 5 s apart, then one 20 s later: the last gap takes two thirds of the width.
    expect(sparkPositions([1, 2, 3, 4], [0, 5_000, 10_000, 30_000])).toEqual([0, 1 / 6, 1 / 3, 1]);
    // No usable timestamps: by index.
    expect(sparkPositions([1, 2, 3], [])).toEqual([0, 0.5, 1]);
    expect(sparkPositions([1, 2, 3], [7, 7, 7])).toEqual([0, 0.5, 1]);
  });

  it('breaks the line after a gap of more than 2.5 intervals', () => {
    expect([...sparkBreaks([0, 5_000, 10_000, 15_000])]).toEqual([]);
    expect([...sparkBreaks([0, 5_000, 10_000, 60_000, 65_000])]).toEqual([3]);
    // A change of interval from 1 s to 60 s is not a gap.
    expect([...sparkBreaks([0, 1_000, 2_000, 3_000, 63_000, 123_000])]).toEqual([]);
    // A pause in a short history is one: a median would read 60 s as the interval.
    expect([...sparkBreaks([0, 1_000, 61_000])]).toEqual([2]);
    // A pause followed by a longer interval is still a gap.
    expect([...sparkBreaks([0, 1_000, 2_000, 602_000, 662_000, 722_000])]).toEqual([3]);
    const { container } = render(
      <Sparkline data={[1, 2, 3, 4, 5]} timestamps={[0, 5_000, 10_000, 60_000, 65_000]} />
    );
    // Two `M`s: the line starts again at the sample after the gap.
    expect(container.querySelector('path')!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
  });

  it('says the latest value, the low, the high and the span in its label', () => {
    expect(sparkLabel([120, 210, 171], [0, 75_000, 150_000])).toBe(
      'Trend over 2m 30s of samples: latest 171, low 120, high 210'
    );
    expect(sparkLabel([3, 1], undefined)).toBe('Trend: latest 1, low 1, high 3');
  });

  it.each([
    [1_500_000_000, '1.5B'],
    [2_500_000, '2.5M'],
    [25_000, '25.0K'],
    [1_250, '1.25K'],
    [42, '42'],
    [4.25, '4.3']
  ])('formats hovered value %s as %s', (value, expected) => {
    render(<Sparkline data={[0, value]} />);
    const svg = screen.getByRole('img');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0 } as DOMRect);
    fireEvent.mouseMove(svg, { clientX: 79 });
    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(svg.querySelector('line')).toBeInTheDocument();
    expect(svg.querySelector('circle')).toBeInTheDocument();
    fireEvent.mouseLeave(svg);
    expect(screen.queryByText(expected)).toBeNull();
  });

  it.each([
    [10_000, '10s ago'],
    [125_000, '2m 5s ago'],
    [7_500_000, '2h 5m ago']
  ])('formats timestamp age %sms as %s', (age, expected) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T12:00:00Z'));
    const now = Date.now();
    render(<Sparkline data={[1, 2]} timestamps={[now - age, now - age]} />);
    const svg = screen.getByRole('img');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0 } as DOMRect);
    fireEvent.mouseMove(svg, { clientX: 79 });
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('clamps tooltip position at both chart edges and tolerates missing timestamps', () => {
    const { rerender } = render(<Sparkline data={[10, 20, 30]} timestamps={[]} />);
    let svg = screen.getByRole('img');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0 } as DOMRect);
    fireEvent.mouseMove(svg, { clientX: 0 });
    expect(screen.getByText('10').parentElement).toHaveStyle({ left: '20px' });
    expect(screen.queryByText(/ago/)).toBeNull();

    rerender(<Sparkline data={[10, 20, 30]} width={80} />);
    svg = screen.getByRole('img');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0 } as DOMRect);
    fireEvent.mouseMove(svg, { clientX: 79 });
    expect(screen.getByText('30').parentElement).toHaveStyle({ left: '60px' });
  });
});
