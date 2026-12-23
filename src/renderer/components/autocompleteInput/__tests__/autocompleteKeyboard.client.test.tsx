/**
 * `AutocompleteInput` from the keyboard: the WAI-ARIA combobox with a listbox popup, list
 * autocomplete and manual selection.
 *
 * The field keeps the focus. The arrow keys move an active option, which the field names through
 * `aria-activedescendant`, and Enter picks it. The pointer moves the same highlight, but Enter picks
 * only an option the keys moved to, so Enter after typing still leaves the field as it did before:
 * the column editor moves to the next row, and a form submits.
 */
import { AutocompleteInput, type AutocompleteOption } from '@renderer/components/autocompleteInput';
import { FormField } from '@renderer/primitives/layout/formSection';
import { fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const OPTIONS: AutocompleteOption[] = [
  { value: 'mongodb', label: 'MongoDB' },
  { value: 'mysql', label: 'MySQL', description: 'relational' },
  { value: 'mariadb', label: 'MariaDB' }
];

type Props = Partial<React.ComponentProps<typeof AutocompleteInput>>;

/** A field holding `value`, with the list open on its matches when `open` is set. */
function setup(props: Props = {}, { open = true }: { open?: boolean } = {}) {
  const onSelect = vi.fn();
  const onChange = vi.fn();
  const onKeyDown = vi.fn();
  const all: React.ComponentProps<typeof AutocompleteInput> = {
    value: '',
    onChange,
    onSelect,
    onKeyDown,
    options: OPTIONS,
    showAllOnFocus: true,
    'data-testid': 'ac',
    ...props
  };
  const view = render(<AutocompleteInput {...all} />);
  const input = screen.getByTestId('ac');
  if (open) fireEvent.focus(input);
  const options = () => screen.queryAllByRole('option');
  const active = () => options().filter((el) => el.getAttribute('aria-selected') === 'true');
  const activeLabel = () => active().map((el) => el.firstChild?.textContent);
  const key = (k: string, init: Partial<KeyboardEventInit> = {}) =>
    fireEvent.keyDown(input, { key: k, ...init });
  return { input, onSelect, onChange, onKeyDown, options, active, activeLabel, key, view, all };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AutocompleteInput: the arrow keys', () => {
  it('has no active option until an arrow key is pressed', () => {
    const { input, active } = setup();

    expect(active()).toEqual([]);
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });

  it('moves down and wraps from the last option to the first', () => {
    const { key, activeLabel } = setup();

    key('ArrowDown');
    expect(activeLabel()).toEqual(['MongoDB']);
    key('ArrowDown');
    key('ArrowDown');
    expect(activeLabel()).toEqual(['MariaDB']);
    key('ArrowDown');
    expect(activeLabel()).toEqual(['MongoDB']);
  });

  it('moves up and wraps from the first option to the last', () => {
    const { key, activeLabel } = setup();

    key('ArrowDown');
    key('ArrowUp');

    expect(activeLabel()).toEqual(['MariaDB']);
  });

  it('opens a shut list on ArrowDown at the first option, and on ArrowUp at the last', () => {
    const { input, key, options, activeLabel } = setup({}, { open: false });
    expect(options()).toEqual([]);

    key('ArrowDown');
    expect(options()).toHaveLength(3);
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(activeLabel()).toEqual(['MongoDB']);

    key('Escape');
    expect(options()).toEqual([]);
    key('ArrowUp');
    expect(activeLabel()).toEqual(['MariaDB']);
  });

  it('takes an arrow key from the caret and from the caller while there is a list', () => {
    const { key, onKeyDown } = setup();

    expect(key('ArrowDown')).toBe(false);
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it('leaves the arrows alone when there is nothing to list', () => {
    const { key, onKeyDown, options } = setup({ value: 'zzz' }, { open: false });

    expect(key('ArrowDown')).toBe(true);
    expect(options()).toEqual([]);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('leaves Home and End with the text caret', () => {
    const { key, activeLabel } = setup();
    key('ArrowDown');

    expect(key('Home')).toBe(true);
    expect(key('End')).toBe(true);
    expect(activeLabel()).toEqual(['MongoDB']);
  });

  it('scrolls the option the keys moved to into view', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const { key } = setup();

    key('ArrowDown');
    key('ArrowDown');

    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(scroll.mock.contexts.at(-1)).toBe(screen.getByTestId('autocomplete-option-mysql'));
  });
});

describe('AutocompleteInput: Enter', () => {
  it('picks the active option, as a click does, and stops there', () => {
    const { key, onSelect, onKeyDown, options } = setup();
    key('ArrowDown');
    key('ArrowDown');

    const notPrevented = key('Enter');

    expect(onSelect).toHaveBeenCalledWith('mysql');
    expect(notPrevented).toBe(false);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(options()).toEqual([]);
  });

  it('with no active option, closes the list and passes the key on, as before', () => {
    const { key, onSelect, onKeyDown, options } = setup();

    const notPrevented = key('Enter');

    expect(onSelect).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0]?.[0].key).toBe('Enter');
    expect(options()).toEqual([]);
  });

  it('passes a Ctrl+Enter on: the dialog runs its primary action, not a pick', () => {
    const { key, onSelect, onKeyDown } = setup();
    key('ArrowDown');

    key('Enter', { ctrlKey: true });

    expect(onSelect).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('picks through `query`: the arrows walk the list `query` filters', () => {
    const { key, onSelect, activeLabel } = setup({
      value: 'MongoDB, ma',
      query: 'ma',
      showAllOnFocus: false
    });
    expect(screen.getAllByRole('option')).toHaveLength(1);

    key('ArrowDown');
    expect(activeLabel()).toEqual(['MariaDB']);
    key('Enter');

    expect(onSelect).toHaveBeenCalledWith('mariadb');
  });
});

describe('AutocompleteInput: Tab, typing and the pointer', () => {
  it('closes on Tab and picks nothing', () => {
    const { key, onSelect, onKeyDown, options } = setup();
    key('ArrowDown');

    const notPrevented = key('Tab');

    expect(notPrevented).toBe(true);
    expect(options()).toEqual([]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('resets the active option when the user types', () => {
    const { input, key, active } = setup();
    key('ArrowDown');
    expect(active()).toHaveLength(1);

    fireEvent.change(input, { target: { value: 'm' } });

    expect(active()).toEqual([]);
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });

  it('moves the active option with the pointer, so there is one highlight', () => {
    const { key, activeLabel, onSelect } = setup();
    key('ArrowDown');

    fireEvent.mouseMove(screen.getByTestId('autocomplete-option-mariadb'), {
      clientX: 10,
      clientY: 50
    });
    expect(activeLabel()).toEqual(['MariaDB']);

    key('ArrowUp');
    expect(activeLabel()).toEqual(['MySQL']);
    key('Enter');
    expect(onSelect).toHaveBeenCalledWith('mysql');
  });

  it('Enter does not pick an option that only the pointer is on', () => {
    // A list can open under a still pointer, and the browser then sends a move. Enter must keep
    // the text the user typed: it leaves the field, as it does with no active option.
    const { input, key, activeLabel, onSelect, onKeyDown } = setup({ value: 'm' });
    fireEvent.mouseMove(screen.getByTestId('autocomplete-option-mariadb'), {
      clientX: 10,
      clientY: 50
    });
    expect(activeLabel()).toEqual(['MariaDB']);
    expect(input).not.toHaveAttribute('aria-activedescendant');

    key('Enter');

    expect(onSelect).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it('ignores a pointer event that did not move, such as one after the list scrolls', () => {
    const { key, activeLabel } = setup();
    const at = { clientX: 10, clientY: 50 };
    fireEvent.mouseMove(screen.getByTestId('autocomplete-option-mariadb'), at);
    key('ArrowUp');
    expect(activeLabel()).toEqual(['MySQL']);

    fireEvent.mouseMove(screen.getByTestId('autocomplete-option-mongodb'), at);

    expect(activeLabel()).toEqual(['MySQL']);
  });
});

describe('AutocompleteInput: what a screen reader gets', () => {
  it('is a combobox that names its listbox and its active option', () => {
    const { input, key, view, all } = setup({ ariaLabel: 'Type of column 1' }, { open: false });
    expect(input).toHaveAttribute('role', 'combobox');
    expect(input).toHaveAttribute('aria-autocomplete', 'list');
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).not.toHaveAttribute('aria-controls');

    key('ArrowDown');

    const listbox = screen.getByRole('listbox', { name: 'Type of column 1' });
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    const first = screen.getByRole('option', { name: 'MongoDB' });
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', first.id);
    expect(screen.getByRole('option', { name: /MySQL/ })).toHaveAttribute('aria-selected', 'false');

    key('ArrowDown');
    const second = screen.getByRole('option', { name: /MySQL/ });
    expect(input).toHaveAttribute('aria-activedescendant', second.id);

    // An option's id follows its value, so a narrower list keeps the same id for it.
    const secondId = second.id;
    view.rerender(<AutocompleteInput {...all} ariaLabel="Type of column 1" value="my" />);
    expect(screen.getByRole('option', { name: /MySQL/ }).id).toBe(secondId);
  });

  it('keeps the options out of the Tab order', () => {
    setup();

    for (const option of screen.getAllByRole('option')) {
      expect(option).toHaveAttribute('tabindex', '-1');
    }
  });

  it("names the listbox after the field's own <label>", () => {
    render(
      <>
        <label htmlFor="x-axis">X axis</label>
        <AutocompleteInput
          id="x-axis"
          value=""
          onChange={vi.fn()}
          onSelect={vi.fn()}
          options={OPTIONS}
          showAllOnFocus
        />
      </>
    );

    fireEvent.focus(screen.getByRole('combobox', { name: 'X axis' }));

    expect(screen.getByRole('listbox', { name: 'X axis' })).toBeInTheDocument();
  });

  /**
   * The Create table dialog's Engine and Order by fields, and the connection dialog's protected
   * lists: a `FormField` labels the field, and the field gives no `ariaLabel` and no `id`. The
   * combobox and its listbox must still be named.
   */
  it("names the combobox and the listbox after the FormField's label", () => {
    render(
      <FormField label="Engine">
        <AutocompleteInput
          value=""
          onChange={vi.fn()}
          onSelect={vi.fn()}
          options={OPTIONS}
          showAllOnFocus
        />
      </FormField>
    );

    const input = screen.getByRole('combobox', { name: 'Engine' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });

    expect(screen.getByRole('listbox', { name: 'Engine' })).toBeInTheDocument();
  });

  it("keeps the caller's ariaLabel inside a FormField", () => {
    render(
      <FormField label="Engine">
        <AutocompleteInput
          value=""
          onChange={vi.fn()}
          onSelect={vi.fn()}
          options={OPTIONS}
          showAllOnFocus
          ariaLabel="Table engine"
        />
      </FormField>
    );

    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Table engine' }), { key: 'ArrowDown' });

    expect(screen.getByRole('listbox', { name: 'Table engine' })).toBeInTheDocument();
  });
});
