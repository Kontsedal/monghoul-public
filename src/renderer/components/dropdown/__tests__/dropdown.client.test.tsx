import { Dropdown, type DropdownOption } from '@renderer/components/dropdown/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// Behavior-level tests. They pin the observable contract (placeholder/selection display,
// open/close, onChange, disabled, search filtering, label/icon, data-testid) rather than the
// styling mechanism.
const options: DropdownOption[] = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
  { value: 'c', label: 'Cherry' }
];

describe('Dropdown', () => {
  it('shows the placeholder when nothing is selected', () => {
    render(<Dropdown options={options} placeholder="Pick fruit" />);
    expect(screen.getByText('Pick fruit')).toBeInTheDocument();
  });

  it('shows the selected option label', () => {
    render(<Dropdown options={options} value="b" />);
    expect(screen.getByText('Banana')).toBeInTheDocument();
  });

  it('opens the menu on trigger click and lists options', () => {
    render(<Dropdown options={options} />);
    expect(screen.queryByRole('button', { name: 'Apple' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button', { name: 'Apple' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cherry' })).toBeInTheDocument();
  });

  it('selects an option, firing onChange and closing the menu', () => {
    const onChange = vi.fn();
    render(<Dropdown options={options} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(screen.getByRole('button', { name: 'Banana' }));
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('button', { name: 'Apple' })).not.toBeInTheDocument();
  });

  it('does not open when disabled', () => {
    render(<Dropdown options={options} disabled />);
    fireEvent.click(screen.getByRole('button'));
    expect(screen.queryByRole('button', { name: 'Apple' })).not.toBeInTheDocument();
  });

  /**
   * The query toolbar's connection, database and collection pickers are this component, so the
   * labels are names the user typed and can be long. A truncated row needs its `title`.
   */
  it('gives every option row its full label as a title', () => {
    const long = 'orders_archive_2026_by_region_and_customer_tier';
    render(<Dropdown options={[...options, { value: 'long', label: long }]} />);
    fireEvent.click(screen.getByRole('button'));
    for (const label of ['Apple', 'Banana', 'Cherry', long]) {
      expect(screen.getByText(label, { selector: '.truncate' })).toHaveAttribute('title', label);
    }
  });

  it('filters options when searchable', () => {
    render(<Dropdown options={options} searchable />);
    fireEvent.click(screen.getByRole('button'));
    const search = screen.getByPlaceholderText('Filter...');
    fireEvent.change(search, { target: { value: 'ban' } });
    expect(screen.getByRole('button', { name: 'Banana' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apple' })).not.toBeInTheDocument();
  });

  it('shows an empty state when a search matches nothing', () => {
    render(<Dropdown options={options} searchable />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.change(screen.getByPlaceholderText('Filter...'), { target: { value: 'zzz' } });
    expect(screen.getByText('No matches')).toBeInTheDocument();
  });

  it('renders a label and icon in the trigger', () => {
    render(
      <Dropdown options={options} label="Sort" icon={<svg data-testid="icon" role="img" />} />
    );
    expect(screen.getByText('Sort')).toBeInTheDocument();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
  });

  /*
   * The trigger is a tab toolbar's label size, `text-10`, so the query toolbar reads in one size
   * beside Run, Explain and Builder.
   */
  it('sets its trigger at the toolbar label size', () => {
    render(<Dropdown options={options} value="b" />);
    const tokens = screen.getByText('Banana').closest('button')!.className.split(/\s+/);
    expect(tokens).toContain('text-10');
    expect(tokens).not.toContain('text-11');
  });

  it('applies data-testid to the container', () => {
    render(<Dropdown options={options} data-testid="my-dd" />);
    expect(screen.getByTestId('my-dd')).toBeInTheDocument();
  });
});
