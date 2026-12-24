/**
 * `AutocompleteInput`'s ranking, its result cap, and the two ways out of an open list: everything
 * `autocompleteInput.client.test.tsx` leaves out. That file covers which options match; this one covers
 * the order they arrive in, which is the part a user actually experiences.
 *
 * The comparator has three levels: shortest label first, then an exact match, then alphabetical.
 * The first level is non-obvious: with a substring filter, the shortest matching label is the one
 * closest to what was typed, so length is a proxy for relevance. Without it, typing `user` in a
 * collection picker surfaces `user_sessions_archive_2024` above `users`. Nothing throws, and a
 * test that only asks whether an option is present cannot see it.
 *
 * `maxResults` slices after the sort, so the cap keeps the best matches. Slicing first would cap
 * the raw list and then rank the leftovers.
 */
import { AutocompleteInput, type AutocompleteOption } from '@renderer/components/autocompleteInput';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const opt = (label: string): AutocompleteOption => ({ value: label, label });

function setup(options: AutocompleteOption[], props: Record<string, unknown> = {}) {
  const onSelect = vi.fn();
  const onChange = vi.fn();
  const { rerender } = render(
    <AutocompleteInput
      value=""
      onChange={onChange}
      onSelect={onSelect}
      options={options}
      data-testid="ac"
      {...props}
    />
  );
  const input = screen.getByTestId('ac');
  /**
   * Types `text` and opens the list; the component is controlled, so the value comes back in.
   *
   * Typing is the whole gesture: `handleInputChange` opens the list itself. A `focus` after it
   * would be wrong, because no browser focuses mid-word, and focus opens the list only when it has
   * something to add beyond the value already in the field.
   */
  const type = (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    rerender(
      <AutocompleteInput
        value={text}
        onChange={onChange}
        onSelect={onSelect}
        options={options}
        data-testid="ac"
        {...props}
      />
    );
  };
  /** The visible options, in the order they are rendered. */
  const shown = () =>
    screen
      .queryAllByRole('option')
      .map((el) => el.textContent)
      .filter((t): t is string => t !== null);
  return { input, onSelect, onChange, type, shown };
}

describe('AutocompleteInput — the order matches arrive in', () => {
  it('puts the shortest matching label first', () => {
    // Length as a proxy for relevance: with a substring filter, the shortest match is the one
    // closest to what was typed. Without this level the archive table outranks the real one.
    const { type, shown } = setup([opt('user_sessions_archive'), opt('users'), opt('user_events')]);

    type('user');

    expect(shown()).toEqual(['users', 'user_events', 'user_sessions_archive']);
  });

  it('prefers an exact match over an equally long one', () => {
    // The tie-break that only fires at equal length, and the one case where alphabetical order
    // would be actively wrong: having typed the whole name, that name must be first.
    const { type, shown } = setup([opt('alpha'), opt('users'), opt('userz')]);

    type('users');

    expect(shown()[0]).toBe('users');
  });

  it('falls back to alphabetical for equal-length inexact matches', () => {
    // `localeCompare`, reached only when neither length nor exactness separates two options —
    // so the list has a stable order instead of echoing whatever order the caller passed.
    const { type, shown } = setup([opt('zeta_x'), opt('beta_x'), opt('alfa_x')]);

    type('_x');

    expect(shown()).toEqual(['alfa_x', 'beta_x', 'zeta_x']);
  });

  it('matches case-insensitively while leaving the labels alone', () => {
    const { type, shown } = setup([opt('Users'), opt('ORDERS')]);

    type('user');

    expect(shown()).toEqual(['Users']);
  });

  it('treats an exact match case-insensitively too', () => {
    // `a.label.toLowerCase() === lowerValue` — typing a name in lower case still counts as
    // having typed it, which is the only way the exact-match rule survives real typing.
    const { type, shown } = setup([opt('AAAAA'), opt('users'), opt('USERS')]);

    type('users');

    expect(shown()[0]).toBe('users');
  });
});

describe('AutocompleteInput — how many arrive', () => {
  it('caps the list at maxResults', () => {
    const { type, shown } = setup(
      Array.from({ length: 20 }, (_, i) => opt(`match_${String(i).padStart(2, '0')}`)),
      { maxResults: 3 }
    );

    type('match');

    expect(shown()).toHaveLength(3);
  });

  it('caps AFTER ranking, so the cap keeps the best matches', () => {
    // The order of `.sort()` and `.slice()`. Slicing first would cap the caller's raw order and
    // then rank the leftovers — here that means the two long names survive and `users`, the one
    // the user was reaching for, is cut.
    const { type, shown } = setup(
      [opt('user_sessions_archive'), opt('user_events_archive'), opt('users')],
      { maxResults: 1 }
    );

    type('user');

    expect(shown()).toEqual(['users']);
  });

  it('shows ten by default', () => {
    const { type, shown } = setup(Array.from({ length: 15 }, (_, i) => opt(`match_${i}`)));

    type('match');

    expect(shown()).toHaveLength(10);
  });

  it('offers nothing for an empty value unless asked to', () => {
    // The default: an empty input shows no list at all, so focusing a field does not cover the
    // form below it with every option there is.
    const { input, shown } = setup([opt('users'), opt('orders')]);

    fireEvent.focus(input);

    expect(shown()).toEqual([]);
  });

  it('offers the first maxResults on focus when showAllOnFocus is set', () => {
    // The opt-in branch of the same `value.length === 0` check, and it applies the cap too — a
    // "show everything" list still must not be a thousand rows long.
    const { input, shown } = setup([opt('a_one'), opt('b_two'), opt('c_three')], {
      showAllOnFocus: true,
      maxResults: 2
    });

    fireEvent.focus(input);

    // Unsorted in this branch: `options.slice(0, maxResults)` keeps the caller's order, which is
    // the right choice when there is no query to rank against.
    expect(shown()).toEqual(['a_one', 'b_two']);
  });

  it('renders no list when nothing matches, rather than an empty box', () => {
    // `shouldShowDropdown` requires a non-empty list, so a no-match query leaves the portal
    // unrendered instead of floating an empty bordered panel over the form.
    const { type, shown } = setup([opt('users')]);

    type('zzz');

    expect(shown()).toEqual([]);
  });
});

describe('AutocompleteInput — closing the list', () => {
  it('closes on Escape without selecting', () => {
    // Escape has to abandon: the list covers the form, and a user who opened it by typing needs a
    // way back that does not commit a value. `autocompleteKeyboard.client.test.tsx` has the other keys.
    const { input, type, shown, onSelect } = setup([opt('users')]);
    type('user');
    expect(shown()).toEqual(['users']);

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(shown()).toEqual([]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('closes on a mousedown outside both the field and the list', () => {
    const { type, shown } = setup([opt('users')]);
    type('user');

    fireEvent.mouseDown(document.body);

    expect(shown()).toEqual([]);
  });

  it('stays open for a mousedown inside the portalled list', () => {
    // The list is a portal, so it is NOT a descendant of the input wrapper — which is why the
    // handler tests both refs. Checking only the wrapper would close the list on the way down
    // to clicking an option in it, and the click would land on nothing.
    const { type, shown } = setup([opt('users')]);
    type('user');

    fireEvent.mouseDown(screen.getByRole('option', { name: 'users' }));

    expect(shown()).toEqual(['users']);
  });

  it('stays open for a mousedown on the field itself', () => {
    const { input, type, shown } = setup([opt('users')]);
    type('user');

    fireEvent.mouseDown(input);

    expect(shown()).toEqual(['users']);
  });

  it('closes when an option is chosen, and reports its VALUE not its label', () => {
    // The value/label split is the whole reason the option is an object: a collection picker
    // shows a display name and hands back an id.
    const onSelect = vi.fn();
    render(
      <AutocompleteInput
        value="use"
        onChange={vi.fn()}
        onSelect={onSelect}
        options={[{ value: 'coll_42', label: 'users' }]}
        data-testid="ac2"
      />
    );
    fireEvent.focus(screen.getByTestId('ac2'));

    fireEvent.click(screen.getByRole('option', { name: 'users' }));

    expect(onSelect).toHaveBeenCalledWith('coll_42');
    expect(screen.queryByRole('option', { name: 'users' })).not.toBeInTheDocument();
  });
});

describe('AutocompleteInput — typing opens and closes the list', () => {
  it('opens as soon as there is something to match against', () => {
    const { input, onChange } = setup([opt('users')]);

    fireEvent.change(input, { target: { value: 'u' } });

    expect(onChange).toHaveBeenCalledWith('u');
  });

  it('closes again when the field is cleared', () => {
    // `setShowDropdown(newValue.length > 0 || showAllOnFocus)` — clearing the field with
    // backspace has to put the list away, not leave the last query's matches floating.
    const { input, type, shown } = setup([opt('users')]);
    type('user');
    expect(shown()).toEqual(['users']);

    fireEvent.change(input, { target: { value: '' } });

    expect(shown()).toEqual([]);
  });

  it('keeps the list open on a cleared field when showAllOnFocus is set', () => {
    // The `|| showAllOnFocus` half of the same expression: for a picker that lists everything,
    // deleting the query goes back to the full list rather than closing.
    const { input, shown } = setup([opt('users'), opt('orders')], { showAllOnFocus: true });
    fireEvent.focus(input);

    fireEvent.change(input, { target: { value: '' } });

    expect(shown()).toEqual(['users', 'orders']);
  });

  it('shows nothing at all while disabled, however much is typed', () => {
    // `!disabled` is a third condition on `shouldShowDropdown`, separate from the input's own
    // disabled attribute — so a value already in the field cannot leave a list open.
    const { shown } = setup([opt('users')], { value: 'user', disabled: true });

    expect(shown()).toEqual([]);
  });
});

/**
 * `updateDropdownPosition`. The list is `position: fixed` in a portal on `document.body`, so this
 * arithmetic is the only thing holding it to the field it belongs to.
 *
 * It differs from `Dropdown`'s in two ways worth pinning. The width is the field's width rather
 * than a clamped constant: an autocomplete list that is wider or narrower than its input reads as
 * belonging to something else. And the height prefers the list's `offsetHeight` when it has one,
 * falling back to `min(256, count * 40 + 8)`. happy-dom reports 0 for `offsetHeight`, so these
 * cases exercise the estimate, which is also what the first measurement uses in a real browser
 * (the element has not been laid out when the deferred callback runs).
 */
describe('AutocompleteInput — where the list lands', () => {
  const rect = (r: { left: number; top: number; width: number; height: number }) =>
    ({
      left: r.left,
      top: r.top,
      right: r.left + r.width,
      bottom: r.top + r.height,
      width: r.width,
      height: r.height,
      x: r.left,
      y: r.top,
      toJSON: () => ({})
    }) as DOMRect;

  const FIELD = { left: 100, top: 300, width: 220, height: 32 };

  /** Opens the list with the field's rect and the viewport both controlled. */
  async function openList(
    o: { field?: typeof FIELD; count?: number; viewport?: { width?: number; height?: number } } = {}
  ) {
    const { field = FIELD, count = 3, viewport } = o;
    vi.stubGlobal('innerWidth', viewport?.width ?? 1000);
    vi.stubGlobal('innerHeight', viewport?.height ?? 800);
    const options = Array.from({ length: count }, (_, i) => opt(`match_${i}`));
    render(
      <AutocompleteInput
        value="match"
        onChange={vi.fn()}
        onSelect={vi.fn()}
        options={options}
        wrapperClassName="wrap-probe"
        data-testid="acp"
      />
    );
    (document.querySelector('.wrap-probe') as HTMLElement).getBoundingClientRect = () =>
      rect(field);

    // Two acts: the effect that schedules the measurement does not run until the first flushes,
    // so a timeout awaited inside it resolves before the component's and leaves the initial
    // `{top: 0, left: 0, width: 0}` in place.
    await act(async () => {
      fireEvent.focus(screen.getByTestId('acp'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const list = screen.getByTestId('autocomplete-dropdown');
    return {
      list,
      at: () => ({ top: list.style.top, left: list.style.left, width: list.style.width })
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hangs below the field and matches its width exactly', async () => {
    // Field spans x 100–320, y 300–332; three options estimate to 3*40+8 = 128, which fits.
    const { at } = await openList();

    expect(at()).toEqual({ top: '336px', left: '100px', width: '220px' });
  });

  it('opens upward when there is no room below and more above', async () => {
    // Field at y 700–732 leaves 68px below against a 128px estimate, and 700 above.
    const { at } = await openList({ field: { ...FIELD, top: 700 } });

    expect(at().top).toBe('568px');
  });

  it('holds an 8px margin at the top after flipping', async () => {
    // A flip computed from a small `spaceAbove` lands negative, which would put the first
    // options above the viewport where they cannot be clicked.
    const { at } = await openList({ field: { ...FIELD, top: 60 }, viewport: { height: 150 } });

    expect(at().top).toBe('8px');
  });

  it('stays below and clamps up when there is less room above than below', async () => {
    // The `spaceAbove > spaceBelow` half. Near the top of the window, flipping would move the
    // list into an even smaller gap, so it stays below and is pulled up to fit instead.
    const { at } = await openList({ field: { ...FIELD, top: 10 }, viewport: { height: 160 } });

    // `viewportHeight - dropdownHeight - 8` = 160 - 128 - 8.
    expect(at().top).toBe('24px');
  });

  it('pulls the list back from the right edge', async () => {
    // A 220px-wide list opening at x 900 would end at 1120, so it moves to 1000 - 220 - 8.
    const { at } = await openList({ field: { ...FIELD, left: 900 } });

    expect(at().left).toBe('772px');
  });

  it('holds an 8px margin at the left edge', async () => {
    const { at } = await openList({ field: { ...FIELD, left: 2 } });

    expect(at().left).toBe('8px');
  });

  it('caps the height estimate at 256px', async () => {
    // The list scrolls past that (`max-h-64`), so estimating the true height would flip a long
    // list upward over a field with room for the scrolling box that actually renders.
    const { at } = await openList({ count: 10, field: { ...FIELD, top: 500 } });

    // 10 options would estimate to 408 and flip; capped at 256 they fit below 532.
    expect(at().top).toBe('536px');
  });

  it('re-measures when the window is resized', async () => {
    const { at } = await openList();
    expect(at().left).toBe('100px');

    (document.querySelector('.wrap-probe') as HTMLElement).getBoundingClientRect = () =>
      rect({ ...FIELD, left: 900 });
    await act(async () => {
      fireEvent(window, new Event('resize'));
    });

    expect(at().left).toBe('772px');
  });

  it('re-measures when anything scrolls', async () => {
    const { at } = await openList();

    (document.querySelector('.wrap-probe') as HTMLElement).getBoundingClientRect = () =>
      rect({ ...FIELD, top: 100 });
    await act(async () => {
      fireEvent.scroll(window);
    });

    expect(at().top).toBe('136px');
  });
});
