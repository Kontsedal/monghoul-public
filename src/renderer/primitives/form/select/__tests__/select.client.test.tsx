import { Select, type SelectOption } from '@renderer/primitives/form/select/index';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const options: SelectOption[] = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
  { value: 'c', label: 'Cherry' }
];

describe('Select', () => {
  it('shows the placeholder when empty and the selected label when set', () => {
    const { rerender } = render(<Select options={options} placeholder="Pick fruit" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Pick fruit');
    rerender(<Select options={options} value="b" placeholder="Pick fruit" />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Banana');
  });

  it('opens on click and lists the options', () => {
    render(<Select options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Apple')).toBeInTheDocument();
    expect(screen.getByText('Cherry')).toBeInTheDocument();
  });

  /**
   * A field that held the focus would keep it under the open list, and its focus ring showed past
   * the list's left edge. A pointer press moves the focus, a scripted `click()` does not, so the
   * trigger takes it itself.
   */
  it('takes the focus from another field when a click opens it', () => {
    render(
      <>
        <input aria-label="name" />
        <Select options={options} />
      </>
    );
    const field = screen.getByLabelText('name');
    field.focus();
    fireEvent.click(screen.getByRole('combobox'));
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
  });

  it('calls onChange and closes when an option is chosen', () => {
    const onChange = vi.fn();
    render(<Select options={options} onChange={onChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByText('Cherry'));
    expect(onChange).toHaveBeenCalledWith('c');
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('autoFocus focuses the trigger on mount, after a native autoFocus field beside it', () => {
    render(
      <>
        <Select options={options} autoFocus data-testid="picked" />
        {/* A native autoFocus focuses during the commit; the select's effect runs after it. */}
        <input autoFocus aria-label="name" />
      </>
    );
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    cleanup();
    render(<Select options={options} />);
    expect(document.activeElement).not.toBe(screen.getByRole('combobox'));
  });

  it('does not open when disabled', () => {
    render(<Select options={options} disabled />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  /**
   * The list rows truncate, and the trigger's `title` only covers the value already chosen. A
   * long option you are choosing FROM needs its own, or its end cannot be read at all.
   */
  it('gives every option row its full label as a title', () => {
    const long = 'Canonical (Strict type fidelity for every BSON type)';
    render(<Select options={[...options, { value: 'long', label: long }]} />);
    fireEvent.click(screen.getByRole('combobox'));
    for (const label of ['Apple', 'Banana', 'Cherry', long]) {
      const option = screen.getByRole('option', { name: label });
      expect(option.querySelector('.truncate')).toHaveAttribute('title', label);
    }
  });

  it('filters options when searchable', () => {
    render(<Select options={options} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'ban' } });
    expect(screen.getByText('Banana')).toBeInTheDocument();
    expect(screen.queryByText('Apple')).toBeNull();
  });
});

/**
 * The KEYBOARD path, the click-outside close, and the accessibility wiring — none of which the
 * five cases above touch.
 *
 * `Select` is the shared primitive the app uses instead of a native `<select>`, so it is
 * on nearly every form in the app. That trade only holds if it behaves like the native control it
 * replaces: a native select opens on Enter or Space, moves through options with the arrows,
 * closes on Escape, and is reachable by Tab. Each of those is hand-written here, and a
 * `role="combobox"` that does none of them is worse than the element it replaced — a screen
 * reader announces a control that then does not respond.
 */
describe('Select — keyboard', () => {
  const openWith = (key: string, props: Record<string, unknown> = {}) => {
    const onChange = vi.fn();
    render(<Select options={options} onChange={onChange} {...props} />);
    const trigger = screen.getByRole('combobox');
    fireEvent.keyDown(trigger, { key });
    return { trigger, onChange };
  };

  it('opens on Enter and on Space, as a native select does', () => {
    expect(openWith('Enter').trigger).toHaveAttribute('aria-expanded', 'true');
    cleanup();
    expect(openWith(' ').trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('closes again on a second Enter', () => {
    const { trigger } = openWith('Enter');
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on Escape', () => {
    const { trigger } = openWith('Enter');
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('moves down and up through the options while open', () => {
    const onChange = vi.fn();
    render(<Select options={options} value="b" onChange={onChange} />);
    const trigger = screen.getByRole('combobox');
    fireEvent.keyDown(trigger, { key: 'Enter' });

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('c');
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith('a');
  });

  it('wraps at both ends rather than sticking', () => {
    const last = vi.fn();
    render(<Select options={options} value="c" onChange={last} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    expect(last).toHaveBeenLastCalledWith('a');

    cleanup();
    const first = vi.fn();
    render(<Select options={options} value="a" onChange={first} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowUp' });
    expect(first).toHaveBeenLastCalledWith('c');
  });

  it('starts from the first option when nothing is selected yet', () => {
    // `findIndex` answers -1, so down has to land on index 0 and up on the last.
    const down = vi.fn();
    render(<Select options={options} onChange={down} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    expect(down).toHaveBeenLastCalledWith('a');

    cleanup();
    const up = vi.fn();
    render(<Select options={options} onChange={up} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowUp' });
    expect(up).toHaveBeenLastCalledWith('c');
  });

  it('ignores the arrows while closed, so they scroll the page instead', () => {
    const onChange = vi.fn();
    render(<Select options={options} value="b" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowUp' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores every key while disabled', () => {
    const { trigger, onChange } = openWith('Enter', { disabled: true });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('ignores a key it has no binding for', () => {
    const { trigger } = openWith('KeyA');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Select — searchable keyboard', () => {
  it('shows a disabled option, will not choose it, and the arrows pass over it', () => {
    const onChange = vi.fn();
    const withDisabled: SelectOption[] = [
      { value: 'a', label: 'Apple' },
      { value: 'b', label: 'Banana', disabled: true, description: 'Out of season' },
      { value: 'c', label: 'Cherry' }
    ];
    render(<Select options={withDisabled} value="a" onChange={onChange} />);
    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);

    const banana = screen.getByText('Banana').closest('[role="option"]')!;
    expect(banana).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(banana);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith('c');
  });

  it('picks the only remaining match on Enter', () => {
    // The whole point of the search box: type enough to narrow to one, then commit without
    // reaching for the mouse.
    const onChange = vi.fn();
    render(<Select options={options} onChange={onChange} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByPlaceholderText('Search...');
    fireEvent.change(search, { target: { value: 'ban' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('does nothing on Enter while several options still match', () => {
    // Committing an arbitrary one of them would be a guess.
    const onChange = vi.fn();
    render(
      <Select
        options={[...options, { value: 'b2', label: 'Banana bread' }]}
        onChange={onChange}
        searchable
      />
    );
    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByPlaceholderText('Search...');
    fireEvent.change(search, { target: { value: 'ban' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
  });

  describe('with several matches', () => {
    const fruit: SelectOption[] = [
      { value: 'a', label: 'Apple' },
      { value: 'b', label: 'Banana' },
      { value: 'b1', label: 'Banana split', disabled: true },
      { value: 'b2', label: 'Banana bread' }
    ];
    const search = () => screen.getByPlaceholderText('Search...');
    const marked = () =>
      document.getElementById(search().getAttribute('aria-activedescendant') ?? '')?.textContent;
    const open = (query = 'ban', value?: string) => {
      const onChange = vi.fn();
      render(
        <Select options={fruit} onChange={onChange} searchable {...(value ? { value } : {})} />
      );
      fireEvent.click(screen.getByRole('combobox'));
      search().focus();
      if (query) fireEvent.change(search(), { target: { value: query } });
      return onChange;
    };

    it('moves over the matches with the arrows, past a disabled one, and wraps', () => {
      const onChange = open();
      expect(search()).not.toHaveAttribute('aria-activedescendant');
      const seen = ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp'].map((key) => {
        fireEvent.keyDown(search(), { key });
        return marked();
      });
      expect(seen).toEqual(['Banana', 'Banana bread', 'Banana', 'Banana bread']);
      expect(onChange).not.toHaveBeenCalled();
    });

    it('chooses the marked match on Enter and gives the focus back to the trigger', () => {
      const onChange = open();
      fireEvent.keyDown(search(), { key: 'ArrowUp' });
      fireEvent.keyDown(search(), { key: 'Enter' });
      expect(onChange).toHaveBeenCalledExactlyOnceWith('b2');
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
      expect(document.activeElement).toBe(screen.getByRole('combobox'));
    });

    it('starts from the chosen option when nothing is typed', () => {
      open('', 'a');
      fireEvent.keyDown(search(), { key: 'ArrowDown' });
      expect(marked()).toBe('Banana');
    });

    it('drops the mark when the text changes, so Enter chooses nothing by surprise', () => {
      const onChange = open();
      fireEvent.keyDown(search(), { key: 'ArrowDown' });
      fireEvent.change(search(), { target: { value: 'bana' } });
      fireEvent.keyDown(search(), { key: 'Enter' });
      expect(onChange).not.toHaveBeenCalled();
    });

    it('closes on Tab, with the focus on the trigger for the browser to move on from', () => {
      open();
      fireEvent.keyDown(search(), { key: 'Tab' });
      expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
      expect(document.activeElement).toBe(screen.getByRole('combobox'));
    });
  });

  it('closes on Escape from inside the search box', () => {
    render(<Select options={options} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByPlaceholderText('Search...'), { key: 'Escape' });
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('matches case-insensitively, and shows nothing for a query that matches none', () => {
    render(<Select options={options} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    const search = screen.getByPlaceholderText('Search...');

    fireEvent.change(search, { target: { value: 'CHER' } });
    expect(screen.getByText('Cherry')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.queryByText('Cherry')).not.toBeInTheDocument();
    expect(screen.queryByText('Apple')).not.toBeInTheDocument();
  });

  it('clears the query when reopened, rather than resuming the last search', () => {
    render(<Select options={options} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'ban' } });
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('combobox'));

    expect(screen.getByPlaceholderText('Search...')).toHaveValue('');
    expect(screen.getByText('Apple')).toBeInTheDocument();
  });
});

describe('Select — closing by pointer', () => {
  /**
   * The outside-click listener is attached on a `setTimeout(0)`, so the very mousedown that
   * opened the dropdown cannot immediately close it again. A test that fires before that tick
   * is testing nothing.
   */
  const settleListener = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  it('closes when the click lands outside it', async () => {
    render(<Select options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
    await settleListener();

    fireEvent.mouseDown(document.body);
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open for a click inside the dropdown, which is rendered in a portal', async () => {
    // The dropdown is portalled to `document.body`, so "outside the container" is not the same
    // as "outside the control" — without the second `contains` check, clicking the search box
    // would close the thing it belongs to.
    render(<Select options={options} searchable />);
    fireEvent.click(screen.getByRole('combobox'));
    await settleListener();

    fireEvent.mouseDown(screen.getByPlaceholderText('Search...'));
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('Select — accessibility wiring', () => {
  it('describes itself as a combobox over a listbox, and links the two', () => {
    render(<Select options={options} value="b" aria-label="Fruit" />);
    const trigger = screen.getByRole('combobox');

    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
    expect(trigger).toHaveAttribute('aria-label', 'Fruit');
    expect(trigger).not.toHaveAttribute('aria-controls');

    fireEvent.click(trigger);
    const listbox = screen.getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
    const selected = screen.getByRole('option', { selected: true });
    expect(selected).toHaveTextContent('Banana');
    expect(trigger.getAttribute('aria-activedescendant')).toBe(selected.id);
    fireEvent.keyDown(trigger, { key: 'Tab' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveAttribute('aria-activedescendant');
  });

  it('labels itself by its visible label when one is given', () => {
    render(<Select options={options} label="Fruit" />);
    const labelledBy = screen.getByRole('combobox').getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)).toHaveTextContent('Fruit');
  });

  it('is reachable by Tab, and drops out of the tab order when disabled', () => {
    const { rerender } = render(<Select options={options} />);
    expect(screen.getByRole('combobox')).toHaveAttribute('tabindex', '0');
    rerender(<Select options={options} disabled />);
    expect(screen.getByRole('combobox')).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('Select — the dropdown clears the surface it was opened from', () => {
  /**
   * The dropdown portals to `document.body`, so it stops being a descendant of the popover it
   * belongs to and competes with it for paint order. A flat number would lose to the result
   * viewer's inline date editor: the timezone dropdown would open in the right place and be painted
   * under the popover's own body, hiding its search box and first few options. See the header
   * comment on `dropdownZIndexFor`.
   *
   * The floor is the `--z-dropdown` step of the scale in `assets/main.css`, read at runtime.
   * happy-dom computes no styles, so these cases see `Z_DROPDOWN_FALLBACK`, and
   * `zIndexScale.client.test.ts` is what keeps that copy equal to the CSS.
   */
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  const dropdownZ = () =>
    Number((document.querySelector('[data-select-dropdown]') as HTMLElement).style.zIndex);

  it('sits one above the highest z-index among its ancestors', async () => {
    render(
      <div style={{ zIndex: 99999, position: 'fixed' }}>
        <Select options={options} />
      </div>
    );
    fireEvent.click(screen.getByRole('combobox'));
    await settle();

    expect(dropdownZ()).toBe(100000);
  });

  it('keeps its floor when nothing above it declares one', async () => {
    render(<Select options={options} />);
    fireEvent.click(screen.getByRole('combobox'));
    await settle();

    // `--z-modal` and `--z-modal-top` are below the floor, so a Select in an ordinary dialog is
    // unaffected by the derivation and lands here.
    expect(dropdownZ()).toBe(2100);
  });

  it('takes the highest ancestor, not the nearest one', async () => {
    render(
      <div style={{ zIndex: 12000, position: 'fixed' }}>
        <div style={{ zIndex: 5, position: 'relative' }}>
          <Select options={options} />
        </div>
      </div>
    );
    fireEvent.click(screen.getByRole('combobox'));
    await settle();

    expect(dropdownZ()).toBe(12001);
  });
});
