import {
  CLICKHOUSE_DATE_NOTE,
  DATE_FORMATS
} from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects';
import type { DateHelperController } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.types';
import { fireEvent, render, screen } from '@testing-library/react';
import React, { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface SelectProbeProps {
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}

interface DayPickerProbeProps {
  month: Date;
  selected?: Date;
  onMonthChange: (month: Date) => void;
  onSelect: (date: Date | undefined) => void;
  modifiers?: {
    counterpart: Date[];
    inRange: (date: Date) => boolean;
  };
}

const mocks = vi.hoisted(() => ({
  selects: [] as SelectProbeProps[],
  dayPickers: [] as DayPickerProbeProps[]
}));

vi.mock('@renderer/components/toolbarButton', () => ({
  ToolbarButton: React.forwardRef<
    HTMLButtonElement,
    React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }
  >(({ active, ...props }, ref) =>
    React.createElement('button', { ...props, ref, 'data-active': active })
  )
}));

vi.mock('@renderer/components/dayPickerDropdown', () => ({
  ThemedMonthsDropdown: () => null,
  ThemedYearsDropdown: () => null
}));

vi.mock('@renderer/primitives/form/select', () => ({
  Select: (props: SelectProbeProps) => {
    mocks.selects.push(props);
    return React.createElement(
      'select',
      {
        'aria-label': props['aria-label'],
        value: props.value,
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
    return React.createElement('div', { 'data-testid': 'day-picker' });
  }
}));

import { DateHelperView } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.view';

const singlePreset = {
  label: 'Today',
  getDate: () => new Date(2024, 0, 15)
};

const inactiveSinglePreset = {
  label: 'Yesterday',
  getDate: () => new Date(2024, 0, 14)
};

const rangePreset = {
  label: 'This week',
  getRange: () => ({ start: new Date(2024, 0, 10), end: new Date(2024, 0, 20) })
};

function makeController(overrides: Partial<DateHelperController> = {}): DateHelperController {
  return {
    open: true,
    onToggleOpen: vi.fn(),
    triggerRef: createRef<HTMLButtonElement>(),
    popoverRef: createRef<HTMLDivElement>(),
    getPopoverStyle: vi.fn(() => ({ top: 12, left: 34 })),
    mode: 'single',
    onModeChange: vi.fn(),
    format: 'newDate',
    formats: [
      { key: 'newDate', label: 'Date()' },
      { key: 'isoDate', label: 'ISODate()' }
    ],
    onFormatChange: vi.fn(),
    timezone: 'UTC',
    onTimezoneChange: vi.fn(),
    timezoneOptions: [
      { value: 'UTC', label: 'UTC' },
      { value: 'Europe/Kyiv', label: 'Kyiv' }
    ],
    singleDate: new Date(2024, 0, 15),
    onSingleDateSelect: vi.fn(),
    singleHours: 9,
    singleMinutes: 8,
    singleSeconds: 7,
    onSingleHoursChange: vi.fn(),
    onSingleMinutesChange: vi.fn(),
    onSingleSecondsChange: vi.fn(),
    range: { from: new Date(2024, 0, 10), to: new Date(2024, 0, 20) },
    onRangeFromSelect: vi.fn(),
    onRangeToSelect: vi.fn(),
    startHours: 1,
    startMinutes: 2,
    startSeconds: 3,
    endHours: 21,
    endMinutes: 22,
    endSeconds: 23,
    onStartHoursChange: vi.fn(),
    onStartMinutesChange: vi.fn(),
    onStartSecondsChange: vi.fn(),
    onEndHoursChange: vi.fn(),
    onEndMinutesChange: vi.fn(),
    onEndSecondsChange: vi.fn(),
    displayMonth: undefined,
    displayMonthTo: undefined,
    onDisplayMonthChange: vi.fn(),
    onDisplayMonthToChange: vi.fn(),
    singlePresets: [singlePreset, inactiveSinglePreset],
    rangePresets: [rangePreset],
    activePreset: 'Today',
    onApplySinglePreset: vi.fn(),
    onApplyRangePreset: vi.fn(),
    // A date is picked in the default stub, so every time field is live.
    canEditSingleTime: true,
    canEditStartTime: true,
    canEditEndTime: true,
    outputCode: 'new Date("2024-01-15T09:08:07.000Z")',
    outputNote: null,
    outputSummary: 'Mon, 15 Jan 2024 09:08:07 UTC',
    outputSpan: null,
    copied: false,
    onCopy: vi.fn(),
    onSetSingleTimeNow: vi.fn(),
    onSetSingleTimeMidnight: vi.fn(),
    onSetRangeAllDay: vi.fn(),
    onSetRangeEndNow: vi.fn(),
    onSingleMonthChange: vi.fn(),
    onRangeFromMonthChange: vi.fn(),
    onRangeToMonthChange: vi.fn(),
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.selects = [];
  mocks.dayPickers = [];
});

describe('DateHelperView', () => {
  it('renders a closed trigger', () => {
    const controller = makeController({ open: false });
    render(<DateHelperView controller={controller} />);

    // Icon-only: the trigger carries its name in `title` rather than a visible label.
    const trigger = screen.getByTitle(/Date helper/);
    expect(trigger).toHaveTextContent('');
    // An open popover is `aria-expanded`, which paints the open look, not the active tint.
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Output')).not.toBeInTheDocument();
    expect(controller.getPopoverStyle).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    expect(controller.onToggleOpen).toHaveBeenCalledOnce();
  });

  it("says under the output that a ClickHouse Date compares at midnight in the column's zone", () => {
    const formats = DATE_FORMATS.clickhouse;
    const { rerender } = render(
      <DateHelperView
        controller={makeController({
          format: 'date',
          formats,
          outputCode: "toDate('2024-01-15')",
          outputNote: CLICKHOUSE_DATE_NOTE
        })}
      />
    );
    expect(screen.getByTestId('date-helper-note')).toHaveTextContent(
      "A Date compares at midnight in the column's time zone."
    );
    // A DateTime64 names its zone in the value: no note.
    rerender(<DateHelperView controller={makeController({ format: 'datetime64', formats })} />);
    expect(screen.queryByTestId('date-helper-note')).toBeNull();
  });

  it('wires single-date controls, presets, shortcuts, output, and hover states', () => {
    const controller = makeController();
    render(<DateHelperView controller={controller} />);

    expect(screen.getByTitle(/Date helper/)).toHaveAttribute('aria-expanded', 'true');
    expect(controller.getPopoverStyle).toHaveBeenCalledOnce();
    // The code is drawn as TYPED runs, one span per token, so the panel's own text content carries
    // the whole expression. The summary line under it is the same instant in words.
    expect(screen.getByTestId('date-helper-output')).toHaveTextContent(controller.outputCode);
    expect(screen.getByTestId('date-helper-summary')).toHaveTextContent(controller.outputSummary!);

    // `radio`: both toggles are `SegmentedGroup`, whose segments are real radio inputs. `Single`
    // and `Date()` are the chosen sides here, so the two clicks below move.
    fireEvent.click(screen.getByRole('radio', { name: 'Range' }));
    fireEvent.click(screen.getByRole('radio', { name: 'ISODate()' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), {
      target: { value: 'Europe/Kyiv' }
    });
    expect(controller.onModeChange).toHaveBeenCalledWith('range');
    expect(controller.onFormatChange).toHaveBeenCalledWith('isoDate');
    expect(controller.onTimezoneChange).toHaveBeenCalledWith('Europe/Kyiv');

    expect(mocks.dayPickers).toHaveLength(1);
    expect(mocks.dayPickers[0]?.month).toEqual(controller.singleDate);
    const selected = new Date(2024, 2, 3);
    const month = new Date(2024, 2, 1);
    mocks.dayPickers[0]?.onSelect(selected);
    mocks.dayPickers[0]?.onMonthChange(month);
    expect(controller.onSingleDateSelect).toHaveBeenCalledWith(selected);
    expect(controller.onSingleMonthChange).toHaveBeenCalledWith(month);

    const activePreset = screen.getByRole('button', { name: 'Today' });
    const inactivePreset = screen.getByRole('button', { name: 'Yesterday' });
    fireEvent.mouseEnter(activePreset);
    fireEvent.mouseLeave(activePreset);
    fireEvent.mouseEnter(inactivePreset);
    fireEvent.mouseLeave(inactivePreset);
    fireEvent.click(activePreset);
    fireEvent.click(inactivePreset);
    expect(controller.onApplySinglePreset).toHaveBeenNthCalledWith(1, singlePreset);
    expect(controller.onApplySinglePreset).toHaveBeenNthCalledWith(2, inactiveSinglePreset);

    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    fireEvent.click(screen.getByRole('button', { name: '00:00' }));
    expect(controller.onSetSingleTimeNow).toHaveBeenCalledOnce();
    expect(controller.onSetSingleTimeMidnight).toHaveBeenCalledOnce();

    const shortcut = screen.getByRole('button', { name: '00:00' });
    fireEvent.mouseEnter(shortcut);
    fireEvent.mouseLeave(shortcut);

    const copy = screen.getByRole('button', { name: 'Copy' });
    fireEvent.mouseEnter(copy);
    fireEvent.mouseLeave(copy);
    fireEvent.click(copy);
    expect(controller.onCopy).toHaveBeenCalledOnce();
  });

  it('supports keyboard, wheel, focus, and pointer editing for named time segments', () => {
    const controller = makeController();
    render(<DateHelperView controller={controller} />);

    const hours = screen.getByRole('spinbutton', { name: 'Time hours' });
    const minutes = screen.getByRole('spinbutton', { name: 'Time minutes' });
    const seconds = screen.getByRole('spinbutton', { name: 'Time seconds' });

    fireEvent.focus(hours);
    fireEvent.mouseEnter(hours);
    fireEvent.keyDown(hours, { key: 'ArrowUp' });
    fireEvent.keyDown(hours, { key: 'ArrowDown' });
    fireEvent.wheel(hours, { deltaY: -1 });
    fireEvent.wheel(hours, { deltaY: 1 });
    expect(controller.onSingleHoursChange).toHaveBeenNthCalledWith(1, 10);
    expect(controller.onSingleHoursChange).toHaveBeenNthCalledWith(2, 8);
    expect(controller.onSingleHoursChange).toHaveBeenNthCalledWith(3, 10);
    expect(controller.onSingleHoursChange).toHaveBeenNthCalledWith(4, 8);

    fireEvent.keyDown(hours, { key: '2' });
    expect(hours).toHaveTextContent('02');
    fireEvent.keyDown(hours, { key: '9' });
    expect(controller.onSingleHoursChange).toHaveBeenLastCalledWith(23);
    expect(minutes).toHaveFocus();

    fireEvent.keyDown(minutes, { key: '4' });
    fireEvent.keyDown(minutes, { key: 'ArrowRight' });
    expect(controller.onSingleMinutesChange).toHaveBeenCalledWith(4);
    expect(seconds).toHaveFocus();

    fireEvent.keyDown(seconds, { key: '5' });
    fireEvent.keyDown(seconds, { key: 'Enter' });
    expect(controller.onSingleSecondsChange).toHaveBeenCalledWith(5);
    expect(seconds).not.toHaveFocus();

    // Escape DISCARDS a half-typed digit rather than committing it: the count has to stay where the
    // Enter above left it.
    const secondsCallsBeforeEscape = vi.mocked(controller.onSingleSecondsChange).mock.calls.length;
    fireEvent.focus(seconds);
    fireEvent.keyDown(seconds, { key: '6' });
    expect(seconds).toHaveTextContent('06');
    fireEvent.keyDown(seconds, { key: 'Escape' });
    expect(vi.mocked(controller.onSingleSecondsChange).mock.calls).toHaveLength(
      secondsCallsBeforeEscape
    );
    expect(seconds).not.toHaveFocus();
    fireEvent.keyDown(seconds, { key: 'ArrowRight' });
    fireEvent.keyDown(seconds, { key: 'Tab', shiftKey: true });
    fireEvent.keyDown(seconds, { key: 'x' });

    fireEvent.blur(hours);
    fireEvent.mouseEnter(hours);
    fireEvent.mouseLeave(hours);
  });

  it('renders both range calendars, modifiers, presets, and range time controls', () => {
    const displayFrom = new Date(2024, 5, 1);
    const displayTo = new Date(2024, 6, 1);
    const controller = makeController({
      mode: 'range',
      activePreset: 'This week',
      displayMonth: displayFrom,
      displayMonthTo: displayTo,
      outputCode: '{ $gte: start, $lte: end }'
    });
    render(<DateHelperView controller={controller} />);

    expect(mocks.dayPickers).toHaveLength(2);
    const [fromPicker, toPicker] = mocks.dayPickers;
    expect(fromPicker?.month).toEqual(displayFrom);
    expect(toPicker?.month).toEqual(displayTo);
    expect(fromPicker?.modifiers?.counterpart).toEqual([controller.range?.to]);
    expect(toPicker?.modifiers?.counterpart).toEqual([controller.range?.from]);
    expect(fromPicker?.modifiers?.inRange(new Date(2024, 0, 15))).toBe(true);
    expect(fromPicker?.modifiers?.inRange(new Date(2024, 0, 10))).toBe(false);
    expect(toPicker?.modifiers?.inRange(new Date(2024, 0, 20))).toBe(false);

    const fromDate = new Date(2024, 1, 2);
    const toDate = new Date(2024, 1, 8);
    fromPicker?.onSelect(fromDate);
    toPicker?.onSelect(toDate);
    fromPicker?.onMonthChange(displayFrom);
    toPicker?.onMonthChange(displayTo);
    expect(controller.onRangeFromSelect).toHaveBeenCalledWith(fromDate);
    expect(controller.onRangeToSelect).toHaveBeenCalledWith(toDate);
    expect(controller.onRangeFromMonthChange).toHaveBeenCalledWith(displayFrom);
    expect(controller.onRangeToMonthChange).toHaveBeenCalledWith(displayTo);

    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(controller.onApplyRangePreset).toHaveBeenCalledWith(rangePreset);
    fireEvent.click(screen.getByRole('button', { name: 'All day' }));
    fireEvent.click(screen.getByRole('button', { name: 'Now' }));
    expect(controller.onSetRangeAllDay).toHaveBeenCalledOnce();
    expect(controller.onSetRangeEndNow).toHaveBeenCalledOnce();

    expect(screen.getByRole('spinbutton', { name: 'From hours' })).toHaveTextContent('01');
    expect(screen.getByRole('spinbutton', { name: 'From minutes' })).toHaveTextContent('02');
    expect(screen.getByRole('spinbutton', { name: 'From seconds' })).toHaveTextContent('03');
    expect(screen.getByRole('spinbutton', { name: 'To hours' })).toHaveTextContent('21');
    expect(screen.getByRole('spinbutton', { name: 'To minutes' })).toHaveTextContent('22');
    expect(screen.getByRole('spinbutton', { name: 'To seconds' })).toHaveTextContent('23');
  });

  it('handles empty dates, reversed ranges, default months, and the copied state', () => {
    const controller = makeController({
      mode: 'range',
      range: undefined,
      copied: true,
      activePreset: null
    });
    const { rerender } = render(<DateHelperView controller={controller} />);

    expect(mocks.dayPickers).toHaveLength(2);
    expect(mocks.dayPickers[0]?.modifiers?.counterpart).toEqual([]);
    expect(mocks.dayPickers[1]?.modifiers?.counterpart).toEqual([]);
    expect(mocks.dayPickers[0]?.modifiers?.inRange(new Date())).toBe(false);
    expect(mocks.dayPickers[1]?.modifiers?.inRange(new Date())).toBe(false);
    expect(mocks.dayPickers[0]?.month).toBeInstanceOf(Date);
    expect(mocks.dayPickers[1]?.month).toBeInstanceOf(Date);

    const copied = screen.getByRole('button', { name: 'Copied' });
    const copiedColor = copied.style.color;
    fireEvent.mouseEnter(copied);
    fireEvent.mouseLeave(copied);
    expect(copied.style.color).toBe(copiedColor);

    mocks.dayPickers = [];
    rerender(
      <DateHelperView
        controller={makeController({
          mode: 'range',
          range: { from: new Date(2024, 0, 20), to: new Date(2024, 0, 10) }
        })}
      />
    );
    expect(mocks.dayPickers[0]?.modifiers?.inRange(new Date(2024, 0, 15))).toBe(true);

    mocks.dayPickers = [];
    rerender(
      <DateHelperView
        controller={makeController({ singleDate: undefined, displayMonth: undefined })}
      />
    );
    expect(mocks.dayPickers[0]?.month).toBeInstanceOf(Date);
  });
});
