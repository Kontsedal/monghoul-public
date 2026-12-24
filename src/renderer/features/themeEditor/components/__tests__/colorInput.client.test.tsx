import { ColorInput } from '@renderer/features/themeEditor/components/colorInput';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ pickers: [] as Array<{ color: string }> }));

vi.mock('react-colorful', () => ({
  HexColorPicker: (props: {
    color: string;
    onChange: (color: string) => void;
    onChangeEnd?: () => void;
  }) => {
    mocks.pickers.push(props);
    // One click is a whole gesture: a move, then its end, as react-colorful sends on pointer-up.
    // The second button is a move with no end yet: a drag still in progress.
    return React.createElement(
      React.Fragment,
      null,
      React.createElement('button', {
        type: 'button',
        'aria-label': `pick from ${props.color}`,
        onClick: () => {
          props.onChange('#abcdef');
          props.onChangeEnd?.();
        }
      }),
      React.createElement('button', {
        type: 'button',
        'aria-label': `move from ${props.color}`,
        onClick: () => props.onChange('#a0a0a0')
      })
    );
  }
}));

/** The recent-colour props every caller passes. A case that probes them names its own after. */
const NO_RECENT = { recentColors: [] as string[], onColorUsed: () => {} };

const swatch = () => screen.getByRole('button', { name: /Click to open picker/ });

describe('ColorInput', () => {
  afterEach(() => {
    mocks.pickers.length = 0;
    vi.restoreAllMocks();
  });

  it('humanises the camelCase key into a label and shows the current hex', () => {
    render(
      <ColorInput {...NO_RECENT} label="backgroundSecondary" value="#101820" onChange={vi.fn()} />
    );

    expect(screen.getByText('Background Secondary')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('#101820');
    expect(swatch()).toHaveStyle({ backgroundColor: '#101820' });
  });

  it('hides the label row in compact mode but keeps it on the swatch title', () => {
    render(
      <ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} compact />
    );

    expect(screen.queryByText('Primary')).toBeNull();
    expect(swatch()).toHaveAttribute('title', 'Primary');
  });

  it('commits only complete six-digit hex values as they are typed', () => {
    const onChange = vi.fn();
    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={onChange} />);
    const input = screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: '#ff00' } });
    expect(input).toHaveValue('#ff00');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '#00FF88' } });
    expect(onChange).toHaveBeenCalledWith('#00FF88');
  });

  it('restores the committed colour when an incomplete value loses focus', () => {
    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);
    const input = screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: 'nope' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('#ff0000');

    // A valid value survives the blur untouched.
    fireEvent.change(input, { target: { value: '#123456' } });
    fireEvent.blur(input);
    expect(input).toHaveValue('#123456');
  });

  it('falls back to black when the theme has no value for the key', () => {
    render(<ColorInput {...NO_RECENT} label="primary" value="" onChange={vi.fn()} />);

    expect(screen.getByRole('textbox')).toHaveValue('#000000');
    expect(swatch()).toHaveStyle({ backgroundColor: '#000000' });
  });

  it('follows the value when the parent changes it (revert, preset switch)', () => {
    const { rerender } = render(
      <ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '#00ff00' } });

    rerender(<ColorInput {...NO_RECENT} label="primary" value="#0000ff" onChange={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('#0000ff');
  });

  it('opens the picker, applies a picked colour, and closes on Escape', () => {
    const onChange = vi.fn();
    const onChangeEnd = vi.fn();
    render(
      <ColorInput
        {...NO_RECENT}
        label="primary"
        value="#ff0000"
        onChange={onChange}
        onChangeEnd={onChangeEnd}
      />
    );

    expect(swatch()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(swatch());
    expect(swatch()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'pick from #ff0000' }));
    // A picker move is `live`, and its end is reported, so a caller keeps the drag as one step.
    expect(onChange).toHaveBeenCalledWith('#abcdef', true);
    expect(onChangeEnd).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox')).toHaveValue('#abcdef');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(swatch()).toHaveAttribute('aria-expanded', 'false');
  });

  // The picker is a portal outside the panel, so it names its keyboard context itself: Cmd+S
  // from the picker saves the theme rather than formatting the query tab behind the panel.
  it('marks the picker as part of the themeEditor keyboard context', () => {
    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);

    fireEvent.click(swatch());

    const picker = screen.getByRole('button', { name: 'pick from #ff0000' });
    expect(picker.closest('[data-kb-context="themeEditor"]')).not.toBeNull();
  });

  it('closes the picker on an outside click but not on a click within it', () => {
    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);
    fireEvent.click(swatch());

    fireEvent.mouseDown(screen.getByRole('button', { name: 'pick from #ff0000' }));
    expect(swatch()).toHaveAttribute('aria-expanded', 'true');

    fireEvent.mouseDown(document.body);
    expect(swatch()).toHaveAttribute('aria-expanded', 'false');
  });

  it('toggles the picker back shut from the swatch', () => {
    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);

    fireEvent.click(swatch());
    fireEvent.click(swatch());
    expect(screen.queryByRole('button', { name: /pick from/ })).toBeNull();
  });

  it('reports swatch hover so the editor can flash the colour in the UI', () => {
    const onSwatchHoverStart = vi.fn();
    const onSwatchHoverEnd = vi.fn();
    const { rerender } = render(
      <ColorInput
        {...NO_RECENT}
        label="primary"
        value="#ff0000"
        onChange={vi.fn()}
        onSwatchHoverStart={onSwatchHoverStart}
        onSwatchHoverEnd={onSwatchHoverEnd}
      />
    );

    expect(swatch()).toHaveAttribute('title', 'Primary — hover to highlight in UI');
    fireEvent.mouseEnter(swatch());
    expect(onSwatchHoverStart).toHaveBeenCalledWith('primary', '#ff0000');
    fireEvent.mouseLeave(swatch());
    expect(onSwatchHoverEnd).toHaveBeenCalled();

    // An unset colour still flashes something rather than an empty string.
    rerender(
      <ColorInput
        {...NO_RECENT}
        label="primary"
        value=""
        onChange={vi.fn()}
        onSwatchHoverStart={onSwatchHoverStart}
        onSwatchHoverEnd={onSwatchHoverEnd}
      />
    );
    fireEvent.mouseEnter(swatch());
    expect(onSwatchHoverStart).toHaveBeenLastCalledWith('primary', '#000000');
  });

  it('anchors the picker under the swatch and keeps it off the left and right edges', () => {
    window.innerWidth = 1000;
    vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 124,
      left: 950,
      right: 1000,
      width: 50,
      height: 24,
      x: 950,
      y: 100,
      toJSON: () => ({})
    } as DOMRect);

    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);
    fireEvent.click(swatch());

    const picker = screen.getByRole('button', { name: /pick from/ }).parentElement!;
    expect(picker).toHaveStyle({ top: '128px', left: '800px' });
  });

  it('flips the picker above a swatch with no room below it', () => {
    window.innerWidth = 1000;
    window.innerHeight = 600;
    // A swatch near the bottom of the theme editor's scroll list: 580 + 4 + 200 > 600.
    vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 556,
      bottom: 580,
      left: 40,
      right: 90,
      width: 50,
      height: 24,
      x: 40,
      y: 556,
      toJSON: () => ({})
    } as DOMRect);

    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);
    fireEvent.click(swatch());

    const picker = screen.getByRole('button', { name: /pick from/ }).parentElement!;
    expect(picker).toHaveStyle({ top: '352px' });
  });

  /**
   * The picker is placed in viewport coordinates against the swatch it belongs to, and it lives in
   * the theme editor's scrollable colour list. `updatePos` must run on scroll as well as on open,
   * or the picker hangs in mid-air, detached from its row.
   */
  it('follows its swatch when the colour list scrolls', () => {
    window.innerWidth = 1000;
    window.innerHeight = 900;
    const rect = (top: number): DOMRect =>
      ({
        top,
        bottom: top + 24,
        left: 40,
        right: 90,
        width: 50,
        height: 24,
        x: 40,
        y: top,
        toJSON: () => ({})
      }) as DOMRect;
    const measure = vi
      .spyOn(HTMLDivElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(rect(100));

    render(<ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />);
    fireEvent.click(swatch());

    const picker = screen.getByRole('button', { name: /pick from/ }).parentElement!;
    expect(picker).toHaveStyle({ top: '128px' });

    // The row scrolls up by 60px, and the list, not `window`, is what emits the event.
    measure.mockReturnValue(rect(40));
    fireEvent.scroll(document.body);

    expect(picker).toHaveStyle({ top: '68px' });
  });

  it('stops listening once the picker is closed', () => {
    const remove = vi.spyOn(window, 'removeEventListener');

    const { unmount } = render(
      <ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />
    );
    fireEvent.click(swatch());
    fireEvent.click(swatch());

    expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function), true);
    unmount();
  });

  describe('the recently used colours', () => {
    it('shows the row in the picker and sets a recent colour as a finished value', () => {
      const onChange = vi.fn();
      const onColorUsed = vi.fn();
      render(
        <ColorInput
          {...NO_RECENT}
          label="primary"
          value="#ff0000"
          onChange={onChange}
          recentColors={['#112233', '#445566']}
          onColorUsed={onColorUsed}
        />
      );
      fireEvent.click(swatch());

      expect(screen.getByTestId('theme-color-recent')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Use #445566' }));
      expect(onChange).toHaveBeenCalledWith('#445566');
      expect(screen.getByRole('textbox')).toHaveValue('#445566');
      expect(onColorUsed).toHaveBeenCalledWith('#445566');
    });

    it('draws no row with no recent colours, and one swatch for each recent colour', () => {
      const { rerender } = render(
        <ColorInput {...NO_RECENT} label="primary" value="#ff0000" onChange={vi.fn()} />
      );
      fireEvent.click(swatch());
      expect(screen.queryByTestId('theme-color-recent')).toBeNull();

      rerender(
        <ColorInput
          {...NO_RECENT}
          label="primary"
          value="#ff0000"
          onChange={vi.fn()}
          recentColors={['#111111', '#222222', '#333333']}
        />
      );
      expect(screen.getAllByRole('button', { name: /^Use #/ })).toHaveLength(3);
    });

    it("reports a picker drag's last colour once, at its end", () => {
      const onColorUsed = vi.fn();
      render(
        <ColorInput
          {...NO_RECENT}
          label="primary"
          value="#ff0000"
          onChange={vi.fn()}
          onColorUsed={onColorUsed}
        />
      );
      fireEvent.click(swatch());
      fireEvent.click(screen.getByRole('button', { name: 'pick from #ff0000' }));
      expect(onColorUsed).toHaveBeenCalledTimes(1);
      expect(onColorUsed).toHaveBeenCalledWith('#abcdef');
    });

    it('reports a typed hex on blur only when it changed the colour', () => {
      const onColorUsed = vi.fn();
      const { rerender } = render(
        <ColorInput
          {...NO_RECENT}
          label="primary"
          value="#ff0000"
          onChange={vi.fn()}
          onColorUsed={onColorUsed}
        />
      );
      const input = screen.getByRole('textbox');

      fireEvent.focus(input);
      fireEvent.blur(input);
      expect(onColorUsed).not.toHaveBeenCalled();

      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '#00ff88' } });
      rerender(
        <ColorInput
          {...NO_RECENT}
          label="primary"
          value="#00ff88"
          onChange={vi.fn()}
          onColorUsed={onColorUsed}
        />
      );
      fireEvent.blur(input);
      expect(onColorUsed).toHaveBeenCalledWith('#00ff88');
    });
  });

  it('reports the field active while its picker is open or its hex field has the focus', () => {
    const onActiveChange = vi.fn();
    render(
      <ColorInput
        {...NO_RECENT}
        label="primary"
        value="#ff0000"
        onChange={vi.fn()}
        onActiveChange={onActiveChange}
      />
    );

    fireEvent.click(swatch());
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onActiveChange).toHaveBeenLastCalledWith(false);

    fireEvent.focus(screen.getByRole('textbox'));
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
    fireEvent.blur(screen.getByRole('textbox'));
    expect(onActiveChange).toHaveBeenLastCalledWith(false);
  });

  describe('the cancel path', () => {
    /** A ColorInput whose parent feeds every change back, as the theme editor does. */
    function Fed(props: {
      onChange: (c: string, live?: boolean) => void;
      onColorUsed: (c: string) => void;
    }) {
      const [value, setValue] = React.useState('#ff0000');
      return (
        <ColorInput
          label="primary"
          value={value}
          recentColors={[]}
          onColorUsed={props.onColorUsed}
          onChange={(c, live) => {
            props.onChange(c, live);
            setValue(c);
          }}
        />
      );
    }

    it('Escape after a drag puts back the colour from before the picker opened, and records nothing more', () => {
      const onChange = vi.fn();
      const onColorUsed = vi.fn();
      render(<Fed onChange={onChange} onColorUsed={onColorUsed} />);
      fireEvent.click(swatch());
      fireEvent.click(screen.getByRole('button', { name: 'pick from #ff0000' }));
      expect(onColorUsed).toHaveBeenCalledTimes(1);

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(onChange).toHaveBeenLastCalledWith('#ff0000', undefined);
      expect(screen.getByRole('textbox')).toHaveValue('#ff0000');
      expect(onColorUsed).toHaveBeenCalledTimes(1);
      expect(swatch()).toHaveAttribute('aria-expanded', 'false');
    });

    it('Escape in the middle of a drag drops it: the colour goes back and none is recorded', () => {
      const onChange = vi.fn();
      const onColorUsed = vi.fn();
      render(<Fed onChange={onChange} onColorUsed={onColorUsed} />);
      fireEvent.click(swatch());
      fireEvent.click(screen.getByRole('button', { name: 'move from #ff0000' }));
      expect(onChange).toHaveBeenLastCalledWith('#a0a0a0', true);

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(onChange).toHaveBeenLastCalledWith('#ff0000', undefined);
      expect(onColorUsed).not.toHaveBeenCalled();
    });

    it('a blur after a half-typed hex records the colour the field committed', () => {
      const onColorUsed = vi.fn();
      render(<Fed onChange={vi.fn()} onColorUsed={onColorUsed} />);
      const input = screen.getByRole('textbox');
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '#00ff88' } });
      fireEvent.change(input, { target: { value: '#00ff8' } });

      fireEvent.blur(input);

      expect(input).toHaveValue('#00ff88');
      expect(onColorUsed).toHaveBeenCalledWith('#00ff88');
    });

    it('Escape in the hex field puts back the colour from the focus, and the blur records nothing', () => {
      const onChange = vi.fn();
      const onColorUsed = vi.fn();
      render(<Fed onChange={onChange} onColorUsed={onColorUsed} />);
      const input = screen.getByRole('textbox');
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: '#00ff88' } });

      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onChange).toHaveBeenLastCalledWith('#ff0000', undefined);
      expect(input).toHaveValue('#ff0000');

      fireEvent.blur(input);
      expect(onColorUsed).not.toHaveBeenCalled();
    });
  });
});
