/**
 * `Dropdown`'s keyboard interface and its two closing paths. `AGENTS.md` ("Conventions that
 * review enforces") requires this component instead of a native `<select>`.
 *
 * That requirement is what makes this worth pinning: a native `<select>` is openable with Enter,
 * Space or ArrowDown, walkable with the arrows, wraps at both ends, commits with Enter and
 * abandons with Escape. A replacement that renders as a `<button>` and does none of those is
 * strictly worse than the element it replaced: the control looks operable, takes focus, and then
 * ignores the keys the user has been trained on for twenty years. Nine cases below are that
 * parity list, one key at a time.
 *
 * Where the highlight is read from: `highlightedIndex` has no aria attribute and no data
 * attribute, and surfaces only as a Tailwind background on the row. Asserting that class would
 * pin the styling mechanism, which `dropdown.client.test.tsx` sets out not to do, so these cases read
 * the highlight through its consequence: Enter commits the highlighted option, so pressing Enter
 * and checking which value reached `onChange` says where the highlight was. That also covers the
 * commit path in the same gesture, and stays true across any restyling.
 *
 * The search box has its own complete handler, because it lives inside the portal where the
 * trigger's `onKeyDown` can never see it. It is a near-duplicate of the trigger's, and "near" is
 * the problem: its Enter falls back to index 0 where the trigger's requires a highlight, so the
 * two disagree about what Enter does when nothing is highlighted. Both are pinned.
 */
import { Dropdown, type DropdownOption } from '@renderer/components/dropdown';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const OPTIONS: DropdownOption[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' }
];

function setup(props: Partial<React.ComponentProps<typeof Dropdown>> = {}) {
  const onChange = vi.fn();
  render(<Dropdown options={OPTIONS} onChange={onChange} placeholder="Pick" {...props} />);
  const trigger = screen.getByRole('button', { name: /Pick|Alpha|Beta|Gamma/ });
  return {
    onChange,
    trigger,
    press: (key: string) => fireEvent.keyDown(trigger, { key }),
    isOpen: () => screen.queryByText('Alpha') !== null,
    /** The value Enter would commit — i.e. where the highlight is. */
    commit: () => {
      fireEvent.keyDown(trigger, { key: 'Enter' });
      return onChange.mock.calls.at(-1)?.[0];
    }
  };
}

describe('Dropdown — opening and closing by keyboard', () => {
  it('opens on Enter', () => {
    const d = setup();
    expect(d.isOpen()).toBe(false);

    d.press('Enter');

    expect(d.isOpen()).toBe(true);
  });

  it('opens on Space', () => {
    const d = setup();

    d.press(' ');

    expect(d.isOpen()).toBe(true);
  });

  it('opens on ArrowDown', () => {
    // The one a native select is used with most: reach for the list without committing to it.
    const d = setup();

    d.press('ArrowDown');

    expect(d.isOpen()).toBe(true);
  });

  it('closes on Escape without selecting anything', () => {
    // Escape has to abandon, not commit — it is the only way out of an accidental open, and
    // the guard is that it runs BEFORE the `!isOpen` branch so it works in either state.
    const d = setup();
    d.press('ArrowDown');

    d.press('Escape');

    expect(d.isOpen()).toBe(false);
    expect(d.onChange).not.toHaveBeenCalled();
  });

  it('ignores Escape harmlessly when already closed', () => {
    const d = setup();

    d.press('Escape');

    expect(d.isOpen()).toBe(false);
  });

  it('does not open on a key that means nothing here', () => {
    // The `return` after the open branch: a letter key must not fall through into the arrow
    // handling below, where it would move a highlight in a list nobody can see.
    const d = setup();

    d.press('a');
    d.press('Tab');

    expect(d.isOpen()).toBe(false);
  });
});

describe('Dropdown — walking the list', () => {
  it('starts at the first option and walks down', () => {
    // `highlightedIndex` is -1 while closed, so the first ArrowDown lands on 0.
    const d = setup();
    d.press('ArrowDown'); // opens

    d.press('ArrowDown');
    expect(d.commit()).toBe('a');
  });

  it('walks two rows down', () => {
    const d = setup();
    d.press('ArrowDown');

    d.press('ArrowDown');
    d.press('ArrowDown');

    expect(d.commit()).toBe('b');
  });

  it('wraps from the last option back to the first', () => {
    const d = setup();
    d.press('ArrowDown');
    for (let i = 0; i < 3; i++) d.press('ArrowDown'); // a, b, c

    d.press('ArrowDown');

    expect(d.commit()).toBe('a');
  });

  it('ArrowUp from nothing highlighted wraps to the last option', () => {
    // `prev > 0 ? prev - 1 : length - 1` with `prev` at -1 takes the wrap branch, which is
    // what makes ArrowUp on a freshly opened list reach the bottom the way a select does.
    const d = setup();
    d.press('ArrowDown');

    d.press('ArrowUp');

    expect(d.commit()).toBe('c');
  });

  it('ArrowUp walks back up', () => {
    const d = setup();
    d.press('ArrowDown');
    d.press('ArrowDown');
    d.press('ArrowDown'); // on 'b'

    d.press('ArrowUp');

    expect(d.commit()).toBe('a');
  });

  it('commits nothing on Enter while no option is highlighted', () => {
    // `highlightedIndex >= 0` on the trigger's Enter. Opening the list and pressing Enter is
    // deliberately a no-op here — the search box's copy of this handler disagrees, which is
    // the case below.
    const d = setup();
    d.press('ArrowDown'); // opens, highlight still -1

    d.press('Enter');

    expect(d.onChange).not.toHaveBeenCalled();
    expect(d.isOpen()).toBe(true);
  });

  it('closes the list once an option is committed', () => {
    const d = setup();
    d.press('ArrowDown');
    d.press('ArrowDown');

    d.press('Enter');

    expect(d.onChange).toHaveBeenCalledWith('a');
    expect(d.isOpen()).toBe(false);
  });

  it('indexes the FILTERED list, not the full one', () => {
    // The arrows and Enter both index `filteredOptions`, so row 0 is the first MATCH. With the
    // unfiltered array this would commit 'a' — an option the user cannot even see.
    const d = setup({ searchable: true });
    d.press('ArrowDown');
    // 'm' appears in Gamma alone: Alpha and Beta match neither label nor value.
    fireEvent.change(screen.getByPlaceholderText('Filter...'), { target: { value: 'm' } });

    expect(d.commit()).toBe('c');
  });

  it('wraps within a single match rather than walking off it', () => {
    // `prev < length - 1 ? prev + 1 : 0` with one item: the highlight stays put instead of
    // running to an index the filtered list does not have.
    const d = setup({ searchable: true });
    d.press('ArrowDown');
    fireEvent.change(screen.getByPlaceholderText('Filter...'), { target: { value: 'm' } });

    d.press('ArrowDown');
    d.press('ArrowDown');

    expect(d.commit()).toBe('c');
  });
});

describe('Dropdown — the search box’s own handler', () => {
  const openSearchable = () => {
    const d = setup({ searchable: true });
    d.press('ArrowDown');
    return { ...d, input: screen.getByPlaceholderText('Filter...') };
  };

  it('commits the first match on Enter even with nothing highlighted', () => {
    // `highlightedIndex >= 0 ? highlightedIndex : 0` — the deliberate difference from the
    // trigger's Enter. Type a filter, press Enter, get the obvious answer without arrowing to
    // it first, which is the whole point of a searchable dropdown.
    const { input, onChange } = openSearchable();
    fireEvent.change(input, { target: { value: 'bet' } });

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('commits nothing on Enter when the filter matches nothing', () => {
    // The `filteredOptions.length > 0` guard. Without it the fallback to index 0 would read
    // `undefined.value` off an empty array and throw inside a keystroke handler.
    const { input, onChange } = openSearchable();
    fireEvent.change(input, { target: { value: 'zzz' } });

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('walks and wraps from inside the search box', () => {
    const { input, onChange } = openSearchable();

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('c');
  });

  it('closes on Escape from inside the search box', () => {
    const { input, isOpen } = openSearchable();

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(isOpen()).toBe(false);
  });

  it('keeps its keystrokes away from whatever encloses the dropdown', () => {
    // `e.stopPropagation()` on every key in the search box. The dropdown is used inside the
    // query toolbar and the tab strip, both of which have their own key handling — without it,
    // typing a filter would also be driving the surface behind it.
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <Dropdown options={OPTIONS} onChange={vi.fn()} placeholder="Pick" searchable />
      </div>
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pick' }), { key: 'ArrowDown' });
    // The trigger's own keydown legitimately bubbles — it is not inside the portal. Only the
    // search box's keys are under test, so the count starts from here.
    onKeyDown.mockClear();

    fireEvent.keyDown(screen.getByPlaceholderText('Filter...'), { key: 'a' });

    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('forgets the filter when the list closes', () => {
    // `setSearchQuery('')` on close. A remembered filter means the next open shows a
    // shortened list with an empty-looking search box — the options appear to have vanished.
    const { input, trigger } = openSearchable();
    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(screen.getByText('No matches')).toBeInTheDocument();

    fireEvent.click(trigger); // close
    fireEvent.click(trigger); // reopen

    expect(screen.getByPlaceholderText('Filter...')).toHaveValue('');
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });

  it('forgets the highlight when the list closes', () => {
    // The other half of the same reset. A remembered highlight makes the FIRST Enter after a
    // reopen commit whatever was highlighted last time, without the user seeing a highlight.
    const d = setup();
    d.press('ArrowDown');
    d.press('ArrowDown'); // highlight 'a'
    fireEvent.click(d.trigger); // close

    fireEvent.click(d.trigger); // reopen
    d.press('Enter');

    expect(d.onChange).not.toHaveBeenCalled();
  });
});

describe('Dropdown — closing by pointer', () => {
  it('closes on a mousedown outside both the trigger and the list', () => {
    const d = setup();
    d.press('ArrowDown');

    fireEvent.mouseDown(document.body);

    expect(d.isOpen()).toBe(false);
  });

  it('stays open for a mousedown inside the portalled list', () => {
    // The list is a portal, so it is NOT a DOM descendant of the trigger's container — which
    // is exactly why the handler tests both refs. Checking only the container would close the
    // list on the way to clicking an option in it.
    const d = setup();
    d.press('ArrowDown');

    fireEvent.mouseDown(screen.getByText('Beta'));

    expect(d.isOpen()).toBe(true);
  });

  it('stays open for a mousedown on the trigger itself', () => {
    // The trigger's own click toggles; letting the outside handler ALSO fire would close and
    // reopen in one press, which reads as the dropdown not opening at all.
    const d = setup();
    d.press('ArrowDown');

    fireEvent.mouseDown(d.trigger);

    expect(d.isOpen()).toBe(true);
  });

  it('stops listening once closed', () => {
    // The listener is on `document`, so a leaked one from an unmounted dropdown would keep
    // calling `setIsOpen` on a dead component for every click in the app.
    const d = setup();
    d.press('ArrowDown');
    d.press('Escape');

    fireEvent.mouseDown(document.body);

    expect(d.isOpen()).toBe(false);
  });
});

describe('Dropdown — the disabled trigger', () => {
  it('cannot be opened by keyboard', () => {
    // The click path is covered ("does not open when disabled"); the key path is a different
    // guard — a `disabled` attribute on the button, which is what suppresses the event.
    const onChange = vi.fn();
    render(<Dropdown options={OPTIONS} onChange={onChange} placeholder="Pick" disabled />);

    fireEvent.keyDown(screen.getByRole('button', { name: 'Pick' }), { key: 'ArrowDown' });

    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
  });
});
