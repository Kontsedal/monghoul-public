import {
  AutocompleteInput,
  type AutocompleteOption
} from '@renderer/components/autocompleteInput/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests. They pin the observable contract (input display, onChange, filtered
// option list, select, showAllOnFocus, disabled, description) rather than the styling mechanism.
const options: AutocompleteOption[] = [
  { value: 'mongodb', label: 'MongoDB' },
  { value: 'postgres', label: 'Postgres' },
  { value: 'mysql', label: 'MySQL', description: 'relational' }
];

const noop = () => {};

describe('AutocompleteInput', () => {
  it('renders the input with its value and placeholder', () => {
    render(
      <AutocompleteInput
        value="mon"
        onChange={noop}
        onSelect={noop}
        options={options}
        placeholder="Search DBs"
      />
    );
    const input = screen.getByRole('combobox');
    expect(input).toHaveValue('mon');
    expect(input).toHaveAttribute('placeholder', 'Search DBs');
  });

  it('calls onChange as the user types', () => {
    const onChange = vi.fn();
    render(<AutocompleteInput value="" onChange={onChange} onSelect={noop} options={options} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'my' } });
    expect(onChange).toHaveBeenCalledWith('my');
  });

  it('shows matching options on focus and hides non-matches', () => {
    render(<AutocompleteInput value="mon" onChange={noop} onSelect={noop} options={options} />);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /MongoDB/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Postgres/ })).not.toBeInTheDocument();
  });

  it('selects an option, firing onSelect and closing the list', () => {
    const onSelect = vi.fn();
    render(<AutocompleteInput value="mon" onChange={noop} onSelect={onSelect} options={options} />);
    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /MongoDB/ }));
    expect(onSelect).toHaveBeenCalledWith('mongodb');
    expect(screen.queryByRole('option', { name: /MongoDB/ })).not.toBeInTheDocument();
  });

  it('shows all options on focus when showAllOnFocus and the value is empty', () => {
    render(
      <AutocompleteInput
        value=""
        onChange={noop}
        onSelect={noop}
        options={options}
        showAllOnFocus
      />
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /MongoDB/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Postgres/ })).toBeInTheDocument();
  });

  it('does not show the list when disabled', () => {
    render(
      <AutocompleteInput value="mon" onChange={noop} onSelect={noop} options={options} disabled />
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.queryByRole('option', { name: /MongoDB/ })).not.toBeInTheDocument();
  });

  it('renders an option description', () => {
    render(<AutocompleteInput value="sql" onChange={noop} onSelect={noop} options={options} />);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getByText(/relational/)).toBeInTheDocument();
  });

  // A form that arrives pre-filled, such as Create Index opened from "duplicate this index", must
  // not greet the user with a suggestion list on top of the row below, offering the value the field
  // already held. A value that exactly names an option is a choice, not a query.
  it('does not open on focus when the value already names an option exactly', () => {
    render(
      <AutocompleteInput
        value="Postgres"
        onChange={noop}
        onSelect={noop}
        options={options}
        showAllOnFocus
      />
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('still opens on focus for a value that only partly names one', () => {
    render(<AutocompleteInput value="Postgre" onChange={noop} onSelect={noop} options={options} />);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /Postgres/ })).toBeInTheDocument();
  });

  // The exact-match test is case-insensitive, matching the ranking comparator's.
  it('treats the exact-value test case-insensitively', () => {
    render(
      <AutocompleteInput value="POSTGRES" onChange={noop} onSelect={noop} options={options} />
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  // A key field such as `id, t` filters by its last column, not by the whole text.
  it('filters by `query` when the caller gives one, and shows all on an empty query', () => {
    const { rerender } = render(
      <AutocompleteInput
        value="Mongo, my"
        query="my"
        onChange={noop}
        onSelect={noop}
        options={options}
      />
    );
    fireEvent.focus(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /MySQL/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Postgres/ })).not.toBeInTheDocument();
    rerender(
      <AutocompleteInput
        value="Mongo, "
        query=""
        onChange={noop}
        onSelect={noop}
        options={options}
        showAllOnFocus
      />
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Mongo, ' } });
    expect(screen.getAllByRole('option')).toHaveLength(3);
  });
});
