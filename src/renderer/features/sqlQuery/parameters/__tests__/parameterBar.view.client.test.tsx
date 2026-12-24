import { signal } from '@kontsedal/olas-core';
import { ParameterBar } from '@renderer/features/sqlQuery/parameters/parameterBar';
import type { ParameterField } from '@renderer/features/sqlQuery/parameters/providerQuery.parameters';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The query parameters' strip of a SQL draft. */

const field = (patch: Partial<ParameterField> & { name: string }): ParameterField => ({
  label: `$${patch.name}`,
  dialect: 'postgresql',
  type: null,
  otherTypes: [],
  value: undefined,
  nullable: true,
  ...patch
});

function mount(fields: ParameterField[]) {
  const api = {
    parameters: {
      fields: signal(fields),
      focusRequest: signal<{ name: string; at: number } | null>(null),
      setValue: vi.fn(() => true),
      unset: vi.fn(() => true),
      leave: vi.fn(),
      describe: vi.fn(async () => {})
    },
    run: vi.fn()
  };
  render(<ParameterBar api={api as never} />);
  return api;
}

afterEach(cleanup);

describe('ParameterBar', () => {
  it('is absent while the text uses no parameter', () => {
    mount([]);
    expect(screen.queryByTestId('parameter-bar')).toBeNull();
  });

  it('shows one field for each name, with its label, its type and its value', () => {
    mount([field({ name: '1', type: 'int', value: '42' }), field({ name: '2' })]);
    const bar = screen.getByRole('group', { name: 'Query parameters' });
    const first = within(bar).getByTestId('parameter 1');
    expect(first).toHaveTextContent('$1 int');
    expect((within(first).getByTestId('edit-value') as HTMLInputElement).value).toBe('42');
    // A field with no value has no Clear button, and its hover says so.
    const second = within(bar).getByTestId('parameter 2');
    expect(within(second).queryByRole('button', { name: /Clear/ })).toBeNull();
    expect(within(second).getByText('$2').getAttribute('title')).toContain('no value entered');
  });

  it('typing saves the value, Enter runs, and Clear forgets the value', () => {
    const api = mount([field({ name: '1', value: 'a' })]);
    const input = screen.getByTestId('edit-value');
    fireEvent.change(input, { target: { value: 'ab' } });
    expect(api.parameters.setValue).toHaveBeenLastCalledWith('1', 'ab');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(api.run).toHaveBeenCalledTimes(1);
    // Enter that ends an IME composition does not run.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(api.run).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Clear the value of $1' }));
    expect(api.parameters.unset).toHaveBeenCalledWith('1');
  });

  it('Escape leaves the field for the SQL editor, and runs nothing', () => {
    const api = mount([field({ name: '1', value: 'a' })]);
    const input = screen.getByTestId('edit-value');
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(api.parameters.leave).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(api.parameters.leave).toHaveBeenCalledTimes(1);
    expect(api.run).not.toHaveBeenCalled();
  });

  it('NULL shows as the type choice; a type that takes no NULL offers none', () => {
    mount([
      field({ name: 'a', label: 'a', type: 'Nullable(String)', value: null }),
      field({ name: 'b', label: 'b', type: 'UInt64', nullable: false, value: '1' })
    ]);
    const a = screen.getByTestId('parameter a');
    expect(within(a).getByTestId('edit-type')).toHaveTextContent('NULL');
    expect(within(a).getByTestId('edit-null')).toBeTruthy();
    const b = screen.getByTestId('parameter b');
    expect(within(b).getByTestId('edit-type')).toHaveTextContent('Value');
  });

  it('a boolean cast gets true and false; a refused name shows why and takes no value', () => {
    mount([
      field({ name: '1', type: 'boolean', value: 'true' }),
      field({ name: 'n', label: 'n', type: 'String', refusal: 'This name is too long.' })
    ]);
    expect(within(screen.getByTestId('parameter 1')).getByTestId('edit-boolean')).toBeTruthy();
    const refused = screen.getByTestId('parameter n');
    expect(refused).toHaveTextContent('This name is too long.');
    expect(within(refused).queryByTestId('edit-value')).toBeNull();
  });

  it('a boolean is true and false in one row, as the grid editor, neither chosen with no value', () => {
    const api = mount([
      field({ name: '1', type: 'bool' }),
      field({ name: '2', type: 'bool', value: 'false' }),
      field({ name: '3', type: 'bool', value: '2026-10-26' }),
      field({ name: '4', type: 'bool', value: null })
    ]);
    const chosen = (name: string) =>
      within(screen.getByTestId(`parameter ${name}`))
        .queryAllByRole('radio')
        .filter((radio) => (radio as HTMLInputElement).checked)
        .map((radio) => radio.getAttribute('aria-label'));
    expect(chosen('1')).toEqual([]);
    expect(chosen('2')).toEqual(['false']);
    expect(chosen('3')).toEqual([]);
    fireEvent.click(within(screen.getByTestId('parameter 1')).getByTestId('edit-boolean-true'));
    expect(api.parameters.setValue).toHaveBeenLastCalledWith('1', 'true');
    api.parameters.setValue.mockClear();
    const fourth = screen.getByTestId('parameter 4');
    fireEvent.click(within(within(fourth).getByTestId('edit-type')).getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'Value' }));
    expect(api.parameters.unset).toHaveBeenCalledWith('4');
    expect(api.parameters.setValue).not.toHaveBeenCalled();
  });

  it('takes no focus when it shows: the user keeps typing in the editor', () => {
    const editor = document.createElement('textarea');
    document.body.appendChild(editor);
    editor.focus();
    mount([
      field({ name: '1', value: 'a' }),
      field({ name: '2', type: 'timestamptz', value: '2026-10-26 10:00:00+00' })
    ]);
    expect(within(screen.getByTestId('parameter 2')).getByTestId('edit-date-input')).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    editor.remove();
  });

  it('a run that misses a value puts the focus in its field', () => {
    const api = mount([field({ name: '1', value: 'a' }), field({ name: '2' })]);
    act(() => api.parameters.focusRequest.set({ name: '2', at: 1 }));
    expect(document.activeElement).toBe(
      within(screen.getByTestId('parameter 2')).getByTestId('edit-value')
    );
  });

  it('a date of either engine takes the calendar in its own text form', () => {
    mount([
      field({ name: '1', type: 'timestamp with time zone' }),
      field({ name: '2', type: 'pg_catalog.date' }),
      field({
        name: 'd',
        label: 'd',
        dialect: 'clickhouse',
        type: "Nullable(DateTime64(3, 'UTC'))"
      }),
      field({ name: 'u', label: 'u', dialect: 'clickhouse', type: 'UUID' })
    ]);
    const placeholder = (name: string) =>
      within(screen.getByTestId(`parameter ${name}`))
        .getByTestId('edit-date-input')
        .getAttribute('placeholder');
    expect(placeholder('1')).toBe('YYYY-MM-DD HH:MM:SS+00');
    expect(placeholder('2')).toBe('YYYY-MM-DD');
    expect(placeholder('d')).toBe('YYYY-MM-DD HH:MM:SS.fff');
    const u = screen.getByTestId('parameter u');
    expect(within(u).queryByTestId('edit-date-input')).toBeNull();
    expect(within(u).getByTestId('edit-value')).toBeTruthy();
  });

  it("shows the server's type, picks its input, and marks a value that does not fit", () => {
    mount([
      field({
        name: '1',
        value: 'abc',
        described: { type: 'integer', base: 'integer', category: 'N' }
      }),
      field({
        name: '2',
        value: 'paid',
        described: {
          type: 'order_status',
          base: 'order_status',
          category: 'E',
          labels: ['new', 'paid']
        }
      }),
      field({ name: '3', value: '7', type: 'int' })
    ]);
    const first = screen.getByTestId('parameter 1');
    expect(first).toHaveTextContent('$1 integer');
    expect(first.getAttribute('data-input')).toBe('integer');
    const value = within(first).getByTestId('edit-value');
    expect(value.getAttribute('aria-invalid')).toBe('true');
    expect(value.getAttribute('title')).toBe('Not a whole number.');
    const second = screen.getByTestId('parameter 2');
    expect(second).toHaveTextContent('$2 order_status');
    expect(second.getAttribute('data-input')).toBe('enum');
    // The enum's labels drop under the field once it has the focus, as the grid's list.
    fireEvent.focus(within(second).getByTestId('edit-value'));
    expect(within(second).getByTestId('edit-enum-option-new')).toBeTruthy();
    const third = within(screen.getByTestId('parameter 3')).getByTestId('edit-value');
    expect(third.getAttribute('aria-invalid')).toBeNull();
  });

  it('a type the server could not tell says so, with its reason in the hover', () => {
    mount([field({ name: '5', unknownType: 'could not determine data type of parameter $5' })]);
    const label = within(screen.getByTestId('parameter 5')).getByText('$5');
    expect(label).toHaveTextContent('$5 type unknown');
    expect(label.getAttribute('title')).toContain(
      'The server could not tell the type: could not determine data type of parameter $5'
    );
  });

  it('asks for the types when the focus comes in from outside the strip, not on a move inside it', () => {
    const api = mount([field({ name: '1' }), field({ name: '2' })]);
    const [first, second] = screen.getAllByTestId('edit-value') as [HTMLElement, HTMLElement];
    fireEvent.focus(first, { relatedTarget: document.body });
    expect(api.parameters.describe).toHaveBeenCalledTimes(1);
    fireEvent.focus(second, { relatedTarget: first });
    expect(api.parameters.describe).toHaveBeenCalledTimes(1);
  });

  it("a date field's focus goes to its text, not to its Value choice", () => {
    const api = mount([field({ name: '2', type: 'timestamptz' })]);
    act(() => api.parameters.focusRequest.set({ name: '2', at: 1 }));
    expect(document.activeElement).toBe(screen.getByTestId('edit-date-input'));
  });
});
