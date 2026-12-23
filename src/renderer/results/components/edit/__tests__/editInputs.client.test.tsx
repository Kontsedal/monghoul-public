import { EditInputs } from '@renderer/results/components/edit/editInputs';
import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
}

interface DayPickerProbeProps {
  month: Date;
  selected?: Date;
  onMonthChange: (month: Date) => void;
  onSelect: (date: Date | undefined) => void;
}

const mocks = vi.hoisted(() => ({
  selects: [] as SelectProbeProps[],
  dayPickers: [] as DayPickerProbeProps[],
  pendingYearChange: null as { from: number; to: number } | null,
  nowInTimezone: vi.fn(() => ({
    year: 2024,
    month: 4,
    day: 15,
    weekday: 3,
    hours: 12,
    minutes: 34,
    seconds: 56
  })),
  toISOInTimezone: vi.fn((date: Date) => date.toISOString())
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selects.push(props);
    const firstValue = props.options[0]?.value;
    const label =
      firstValue === 'string' ? 'Type' : firstValue === 'true' ? 'Boolean value' : 'Timezone';
    return React.createElement(
      'select',
      {
        'aria-label': label,
        value: props.value,
        disabled: props.disabled,
        onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
          props.onChange(event.target.value)
      },
      props.options.map((option) =>
        React.createElement('option', { key: option.value, value: option.value }, option.label)
      )
    );
  }
}));

vi.mock('react-day-picker', () => ({
  DayPicker: (props: DayPickerProbeProps) => {
    mocks.dayPickers.push(props);
    return React.createElement('div', { 'data-testid': 'edit-day-picker' });
  }
}));

vi.mock('@renderer/components/dayPickerDropdown', () => ({
  ThemedMonthsDropdown: () => null,
  ThemedYearsDropdown: () => null
}));

vi.mock('@renderer/utils/pendingYearChange', () => ({
  consumePendingYearChange: vi.fn(() => {
    const change = mocks.pendingYearChange;
    mocks.pendingYearChange = null;
    return change;
  })
}));

vi.mock('@renderer/features/mongodbQuery/queryToolbar/timezoneHelpers', () => ({
  getTimezoneOptions: () => [
    { value: 'UTC', label: 'UTC' },
    { value: 'local', label: 'Local' },
    // A real zone far from UTC, so a case can put the two on different CALENDAR DAYS.
    { value: 'Asia/Tokyo', label: 'Tokyo' },
    { value: 'Invalid/Timezone', label: 'Invalid' }
  ],
  nowInTimezone: mocks.nowInTimezone,
  toISOInTimezone: mocks.toISOInTimezone
}));

const baseProps: React.ComponentProps<typeof EditInputs> = {
  currentType: 'string',
  value: 'hello',
  onTypeChange: vi.fn(),
  onValueChange: vi.fn(),
  onKeyDown: vi.fn()
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selects = [];
  mocks.dayPickers = [];
  mocks.pendingYearChange = null;
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn()
  });
});

describe('EditInputs', () => {
  it('wires ordinary value and type editing across size, error, and saving states', () => {
    const onTypeChange = vi.fn();
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    const { rerender } = render(
      <EditInputs
        {...baseProps}
        error="Invalid value"
        isSmall
        onTypeChange={onTypeChange}
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
      />
    );

    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('hello');
    expect(input).toHaveAttribute('placeholder', 'Enter text...');
    expect(input).toHaveClass('h-6', 'text-10', 'px-1.5');
    // The border is a class, because the row's fields have a `:focus` treatment that cannot be
    // expressed inline. The error state still owns the border.
    expect(input).toHaveClass('border-error');

    fireEvent.change(input, { target: { value: 'updated' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), {
      target: { value: 'double' }
    });
    expect(onValueChange).toHaveBeenCalledWith('updated');
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(onTypeChange).toHaveBeenCalledWith('double');

    rerender(<EditInputs {...baseProps} currentType="objectId" value="abc123" isSaving />);
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('textbox')).toHaveClass('h-7', 'text-10', 'px-2');
    expect(screen.getByRole('combobox', { name: 'Type' })).toBeDisabled();
  });

  it('renders boolean and null editors and converts boolean select values', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <EditInputs {...baseProps} currentType="boolean" value onValueChange={onValueChange} />
    );

    const booleanSelect = screen.getByRole('combobox', { name: 'Boolean value' });
    expect(booleanSelect).toHaveValue('true');
    fireEvent.change(booleanSelect, { target: { value: 'false' } });
    fireEvent.change(booleanSelect, { target: { value: 'true' } });
    expect(onValueChange).toHaveBeenNthCalledWith(1, false);
    expect(onValueChange).toHaveBeenNthCalledWith(2, true);

    rerender(<EditInputs {...baseProps} currentType="null" value={null} />);
    expect(screen.getByText('null')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('supports filtering, pointer selection, keyboard navigation, and outside dismissal for enums', () => {
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    const props = {
      ...baseProps,
      value: '',
      enumValues: ['Alpha', 'Beta', 'Gamma'],
      onValueChange,
      onKeyDown
    };
    const { rerender } = render(<EditInputs {...props} />);
    const input = screen.getByRole('textbox');

    fireEvent.mouseDown(document.body);
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onValueChange).toHaveBeenLastCalledWith('Gamma');

    fireEvent.focus(input);
    fireEvent.mouseEnter(screen.getByText('Beta'));
    fireEvent.mouseDown(screen.getByText('Beta'));
    expect(onValueChange).toHaveBeenLastCalledWith('Beta');

    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onKeyDown).toHaveBeenCalledOnce();

    fireEvent.change(input, { target: { value: 'al' } });
    expect(onValueChange).toHaveBeenLastCalledWith('al');
    rerender(<EditInputs {...props} value="al" />);
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
  });

  it('edits valid dates through the calendar, time segments, timezone, and presets', () => {
    const onValueChange = vi.fn();
    render(
      <EditInputs
        {...baseProps}
        currentType="date"
        value="2024-05-15T10:20:30.000Z"
        onValueChange={onValueChange}
      />
    );

    const input = screen.getByRole('textbox');
    const button = screen.getByTitle('Pick date');
    Object.defineProperty(button, 'getBoundingClientRect', {
      configurable: true,
      value: () =>
        ({
          top: 700,
          bottom: 724,
          left: 100,
          right: 200,
          width: 100,
          height: 24,
          x: 100,
          y: 700,
          toJSON: () => ({})
        }) as DOMRect
    });

    fireEvent.change(input, { target: { value: 'manual date' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.mouseEnter(button);
    fireEvent.mouseLeave(button);
    fireEvent.click(button);

    expect(screen.getByTestId('edit-day-picker')).toBeInTheDocument();
    const popover = screen.getByTestId('edit-day-picker').closest('.fixed') as HTMLElement;
    expect(popover.style.transform).toBe('translateY(-100%)');
    expect(mocks.dayPickers.at(-1)?.selected).toEqual(new Date(2024, 4, 15));

    const picker = mocks.dayPickers.at(-1)!;
    const callsBeforeUndefined = onValueChange.mock.calls.length;
    act(() => picker.onSelect(undefined));
    expect(onValueChange).toHaveBeenCalledTimes(callsBeforeUndefined);
    act(() => picker.onSelect(new Date(2024, 5, 2)));
    expect(onValueChange).toHaveBeenLastCalledWith('2024-06-02T10:20:30.000Z');

    act(() => mocks.dayPickers.at(-1)!.onMonthChange(new Date(2024, 6, 1)));
    mocks.pendingYearChange = { from: 2024, to: 2026 };
    act(() => mocks.dayPickers.at(-1)!.onMonthChange(new Date(2026, 6, 1)));
    expect(onValueChange).toHaveBeenLastCalledWith('2026-05-15T10:20:30.000Z');

    const [hours, minutes, seconds] = screen.getAllByRole('spinbutton');
    expect(hours).toHaveTextContent('10');
    expect(minutes).toHaveTextContent('20');
    expect(seconds).toHaveTextContent('30');

    fireEvent.focus(hours!);
    fireEvent.mouseEnter(hours!);
    fireEvent.keyDown(hours!, { key: 'ArrowUp' });
    fireEvent.keyDown(hours!, { key: 'ArrowDown' });
    fireEvent.wheel(hours!, { deltaY: -1 });
    fireEvent.wheel(hours!, { deltaY: 1 });
    expect(onValueChange).toHaveBeenCalledWith('2024-05-15T11:20:30.000Z');
    expect(onValueChange).toHaveBeenCalledWith('2024-05-15T09:20:30.000Z');

    fireEvent.keyDown(hours!, { key: '2' });
    expect(hours).toHaveTextContent('02');
    fireEvent.keyDown(hours!, { key: '9' });
    expect(onValueChange).toHaveBeenLastCalledWith('2024-05-15T23:20:30.000Z');
    expect(minutes).toHaveFocus();

    fireEvent.keyDown(minutes!, { key: '4' });
    fireEvent.keyDown(minutes!, { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenLastCalledWith('2024-05-15T10:04:30.000Z');
    expect(seconds).toHaveFocus();

    fireEvent.keyDown(seconds!, { key: '5' });
    fireEvent.keyDown(seconds!, { key: 'Enter' });
    expect(onValueChange).toHaveBeenLastCalledWith('2024-05-15T10:20:05.000Z');
    expect(seconds).not.toHaveFocus();
    fireEvent.focus(seconds!);
    fireEvent.keyDown(seconds!, { key: '6' });
    fireEvent.keyDown(seconds!, { key: 'ArrowRight' });
    fireEvent.keyDown(seconds!, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(seconds!, { key: 'x' });
    fireEvent.mouseEnter(seconds!);
    fireEvent.mouseLeave(seconds!);
    fireEvent.keyDown(seconds!, { key: 'Escape' });
    expect(screen.queryByTestId('edit-day-picker')).not.toBeInTheDocument();

    fireEvent.click(button);
    expect(screen.getByTestId('edit-day-picker')).toBeInTheDocument();

    for (const label of [
      'Now',
      'Today',
      'Yesterday',
      'Start of week',
      'Start of month',
      'Start of year'
    ]) {
      const preset = screen.getByRole('button', { name: label });
      fireEvent.mouseEnter(preset);
      fireEvent.mouseLeave(preset);
      fireEvent.click(preset);
    }
    expect(mocks.nowInTimezone).toHaveBeenCalled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
      target: { value: 'local' }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(mocks.toISOInTimezone).toHaveBeenLastCalledWith(expect.any(Date), 'local');

    fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
      target: { value: 'Invalid/Timezone' }
    });
    expect(screen.getAllByRole('spinbutton')).toHaveLength(3);

    fireEvent.mouseLeave(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('edit-day-picker')).not.toBeInTheDocument();
  });

  it('handles invalid dates, disabled controls, below placement, and portal-aware outside clicks', async () => {
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    const { rerender } = render(
      <EditInputs
        {...baseProps}
        currentType="date"
        value="not-a-date"
        error="Invalid date"
        isSaving
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
      />
    );

    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('textbox')).toHaveClass('border-error');
    const disabledButton = screen.getByTitle('Pick date');
    expect(disabledButton).toBeDisabled();
    // Saving suppresses the hover, which is `enabled:` reading the `disabled` the button already
    // carries rather than an `isSaving` check inside a handler. The claim here is the `enabled:`
    // guard, not the hue: primary is for a state, and a hover is not one
    // (`.wiki/guides/ui-guide.md` principle 2).
    expect(disabledButton.className).toContain('enabled:hover:text-foreground');
    fireEvent.click(disabledButton);
    expect(screen.queryByTestId('edit-day-picker')).not.toBeInTheDocument();

    rerender(
      <EditInputs
        {...baseProps}
        currentType="date"
        value="not-a-date"
        onValueChange={onValueChange}
        onKeyDown={onKeyDown}
      />
    );
    const input = screen.getByRole('textbox');
    const button = screen.getByTitle('Pick date');
    fireEvent.change(input, { target: { value: '2024-01-01' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onValueChange).toHaveBeenCalledWith('2024-01-01');
    expect(onKeyDown).toHaveBeenCalledOnce();

    // The picker button's hover colour is `enabled:hover:text-foreground`: CSS, with no handler to
    // call. What matters is that the button carries the resting colour and takes the hover variant
    // at all.
    expect(button.className).toContain('text-foreground-tertiary');
    expect(button.className).toContain('enabled:hover:text-foreground');
    fireEvent.click(button);
    expect(screen.getByTestId('edit-day-picker')).toBeInTheDocument();
    const popover = screen.getByTestId('edit-day-picker').closest('.fixed') as HTMLElement;
    expect(popover.style.transform).toBe('');
    // An OPEN picker keeps the primary colour: the `open ? 'text-primary' : …` branch on the class,
    // so the pointer leaving is no part of it.
    expect(button.className).toContain('text-primary');
    expect(button.className).not.toContain('enabled:hover:');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    });

    const siblingPortal = document.createElement('div');
    siblingPortal.style.position = 'fixed';
    const portalChild = document.createElement('button');
    siblingPortal.appendChild(portalChild);
    document.body.appendChild(siblingPortal);
    fireEvent.mouseDown(portalChild);
    expect(screen.getByTestId('edit-day-picker')).toBeInTheDocument();
    siblingPortal.remove();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('edit-day-picker')).not.toBeInTheDocument();
  });

  /**
   * The fallback the picker takes when the stored value does not parse. It must use today's date
   * in the SELECTED zone. Reading `getUTCDate()` whatever the dropdown said would open on the wrong
   * day near midnight for every non-UTC zone, and would hand those UTC parts to the LOCAL
   * `new Date(y, m, d)` the calendar draws. Only `Date` is faked: faking timers wholesale breaks
   * the popover's deferred measurement.
   */
  it('opens an unparseable date on today in the SELECTED zone, not in UTC', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 23:30 UTC on the 15th is 08:30 on the 16th in Tokyo.
      vi.setSystemTime(new Date('2024-05-15T23:30:00.000Z'));
      render(<EditInputs {...baseProps} currentType="date" value="not a date" />);

      // The zone dropdown lives IN the popover, so the picker opens first.
      fireEvent.click(screen.getByTitle('Pick date'));
      expect(mocks.dayPickers.at(-1)?.selected).toEqual(new Date(2024, 4, 15));

      fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
        target: { value: 'Asia/Tokyo' }
      });

      expect(mocks.dayPickers.at(-1)?.selected).toEqual(new Date(2024, 4, 16));
    } finally {
      vi.useRealTimers();
    }
  });

  it('still opens on UTC today when UTC is what is selected', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2024-05-15T23:30:00.000Z'));
      render(<EditInputs {...baseProps} currentType="date" value="not a date" />);

      fireEvent.click(screen.getByTitle('Pick date'));

      expect(mocks.dayPickers.at(-1)?.selected).toEqual(new Date(2024, 4, 15));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("EditInputs: the JSON text of a SQL value's node", () => {
  it('a JSON type is a plain text field with no MongoDB placeholder', () => {
    const onValueChange = vi.fn();
    render(
      <EditInputs
        currentType="json"
        value='{"a": 1}'
        typeOptions={[
          { value: 'string', label: 'String' },
          { value: 'json', label: 'JSON' }
        ]}
        onTypeChange={vi.fn()}
        onValueChange={onValueChange}
      />
    );
    const input = screen.getByTestId('edit-value') as HTMLInputElement;
    expect(input.value).toBe('{"a": 1}');
    expect(input.placeholder).toBe('');
    fireEvent.change(input, { target: { value: '[1, 2]' } });
    expect(onValueChange).toHaveBeenCalledWith('[1, 2]');
  });
});
