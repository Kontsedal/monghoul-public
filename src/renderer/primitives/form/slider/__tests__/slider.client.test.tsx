import { Slider } from '@renderer/primitives/form/slider';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The renderer's first range control. What a rendered test can see is the accessibility tree,
 * the native input's value model and the commit boundaries; the fill geometry is an inline
 * gradient happy-dom does not paint, so `bun run layout:check` and the story carry that half.
 */

function Controlled({
  initial,
  onCommit,
  resetValue
}: {
  initial: number;
  onCommit?: () => void;
  resetValue?: number;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Slider
      label="Hue shift"
      value={value}
      min={-180}
      max={180}
      resetValue={resetValue}
      onChange={setValue}
      onCommit={onCommit}
      formatValue={(v) => `${v > 0 ? '+' : ''}${v}°`}
    />
  );
}

describe('Slider', () => {
  it('is a labelled native slider with the range it was given', () => {
    render(<Controlled initial={38} />);

    const slider = screen.getByRole('slider', { name: 'Hue shift' });
    expect(slider).toHaveAttribute('min', '-180');
    expect(slider).toHaveAttribute('max', '180');
    expect(slider).toHaveValue('38');
  });

  it('renders the formatted readout beside the track', () => {
    render(<Controlled initial={38} />);
    expect(screen.getByText('+38°')).toBeInTheDocument();
  });

  it('reports moves live and commits once per gesture end', () => {
    const onCommit = vi.fn();
    render(<Controlled initial={0} onCommit={onCommit} />);
    const slider = screen.getByRole('slider', { name: 'Hue shift' });

    fireEvent.change(slider, { target: { value: '25' } });
    fireEvent.change(slider, { target: { value: '50' } });
    expect(slider).toHaveValue('50');
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('commits after a keyboard step, and only for keys that move the thumb', () => {
    const onCommit = vi.fn();
    render(<Controlled initial={0} onCommit={onCommit} />);
    const slider = screen.getByRole('slider', { name: 'Hue shift' });

    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    fireEvent.keyUp(slider, { key: 'Home' });
    expect(onCommit).toHaveBeenCalledTimes(2);

    fireEvent.keyUp(slider, { key: 'Tab' });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('double-click resets to the anchor and commits', () => {
    const onCommit = vi.fn();
    render(<Controlled initial={120} resetValue={0} onCommit={onCommit} />);
    const slider = screen.getByRole('slider', { name: 'Hue shift' });

    fireEvent.doubleClick(slider);

    expect(slider).toHaveValue('0');
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('double-click does nothing without a resetValue, and nothing while disabled', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Slider label="Opacity" value={70} min={0} max={100} onChange={onChange} />
    );
    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Opacity' }));
    expect(onChange).not.toHaveBeenCalled();

    rerender(
      <Slider
        label="Opacity"
        value={70}
        min={0}
        max={100}
        resetValue={0}
        onChange={onChange}
        disabled
      />
    );
    const slider = screen.getByRole('slider', { name: 'Opacity' });
    expect(slider).toBeDisabled();
    fireEvent.doubleClick(slider);
    expect(onChange).not.toHaveBeenCalled();
  });
});
