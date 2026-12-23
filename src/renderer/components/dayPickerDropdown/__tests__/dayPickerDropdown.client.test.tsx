import { ThemedYearsDropdown } from '@renderer/components/dayPickerDropdown/index';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// react-day-picker's DropdownProps is broad; the component only reads value/onChange/disabled.
const props = (over: Record<string, unknown>) =>
  ({ value: 2024, onChange: vi.fn(), options: [], ...over }) as Parameters<
    typeof ThemedYearsDropdown
  >[0];

describe('ThemedYearsDropdown', () => {
  it('renders the year as a numeric text input', () => {
    render(<ThemedYearsDropdown {...props({})} />);
    expect(screen.getByRole('textbox')).toHaveValue('2024');
  });

  it('commits a full 4-digit year through onChange', () => {
    const onChange = vi.fn();
    render(<ThemedYearsDropdown {...props({ onChange })} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '2030' } });
    expect(onChange).toHaveBeenCalled();
  });
});
