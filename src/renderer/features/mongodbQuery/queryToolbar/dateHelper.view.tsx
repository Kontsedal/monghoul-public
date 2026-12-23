import { ThemedMonthsDropdown, ThemedYearsDropdown } from '@renderer/components/dayPickerDropdown';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import type {
  DateHelperController,
  Mode,
  OutputFormat
} from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.types';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { cn } from '@renderer/utils/cn';
import { memo, useCallback, useRef, useState } from 'react';
import { DayPicker } from 'react-day-picker';
import { createPortal } from 'react-dom';
import { MdCalendarMonth } from 'react-icons/md';
import { DateOutputPanel } from './dateHelper.output';

const NAV_START = new Date(1800, 0);
const NAV_END = new Date(2200, 11);
const RANGE_MODIFIERS_CLASS_NAMES = {
  counterpart: 'rdp-range-endpoint',
  inRange: 'rdp-range-middle-custom'
};

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function TimeSegment({
  ariaLabel,
  value,
  max,
  disabled,
  onChange,
  onNext
}: {
  ariaLabel: string;
  value: number;
  max: number;
  /** No date for this field to belong to — see the controller's `canEdit*Time`. */
  disabled?: boolean;
  onChange: (v: number) => void;
  onNext?: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [focused, setFocused] = useState(false);
  /**
   * The digits typed so far, or `null` when not mid-edit.
   *
   * `commitBuf` takes the buffer as an ARGUMENT rather than reading it back, because a keystroke
   * computes the next buffer and commits it in the same tick: reading state there would see the
   * previous render's value.
   */
  const [buf, setBuf] = useState<string | null>(null);

  const step = useCallback(
    (delta: number) => onChange((value + delta + max + 1) % (max + 1)),
    [value, max, onChange]
  );

  const commitBuf = useCallback(
    (raw: string) => {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n)) onChange(Math.min(max, Math.max(0, n)));
      setBuf(null);
    },
    [max, onChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        step(1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
        if (onNext) {
          e.preventDefault();
          if (buf) commitBuf(buf);
          onNext();
        }
      } else if (e.key === 'Escape') {
        setBuf(null);
        ref.current?.blur();
      } else if (e.key === 'Enter') {
        if (buf) commitBuf(buf);
        ref.current?.blur();
      } else if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        const next = (buf ?? '') + e.key;
        if (next.length >= 2) {
          commitBuf(next);
          onNext?.();
        } else {
          setBuf(next);
        }
      }
    },
    [step, commitBuf, onNext, buf]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      e.preventDefault();
      step(e.deltaY < 0 ? 1 : -1);
    },
    [step]
  );

  const display = buf ? buf.padStart(2, '0').slice(-2) : value.toString().padStart(2, '0');

  if (disabled) {
    return (
      <span
        role="spinbutton"
        aria-label={ariaLabel}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-disabled="true"
        className="inline-flex items-center justify-center w-[22px] h-[22px] text-11 font-mono font-medium select-none rounded"
        style={{ color: 'var(--color-foreground-tertiary)', opacity: 0.5, cursor: 'not-allowed' }}
      >
        {value.toString().padStart(2, '0')}
      </span>
    );
  }

  return (
    <span
      ref={ref}
      tabIndex={0}
      role="spinbutton"
      aria-label={ariaLabel}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      data-own-focus-ring
      onKeyDown={handleKeyDown}
      onWheel={handleWheel}
      onFocus={() => {
        setFocused(true);
        setBuf(null);
      }}
      onBlur={() => {
        setFocused(false);
        if (buf) commitBuf(buf);
      }}
      className={cn(
        'inline-flex items-center justify-center w-[22px] h-[22px] text-11 font-mono font-medium cursor-text select-none rounded transition-colors duration-100',
        // A focused segment keeps its primary fill on hover. Same widget as `editInputs`'
        // `TimeSegment`, so the same conversion.
        focused ? 'text-background bg-primary' : 'text-foreground bg-transparent hover:bg-hover'
      )}
      style={{ caretColor: 'transparent' }}
    >
      {display}
    </span>
  );
}

function TimeInput({
  label,
  hours,
  minutes,
  seconds,
  disabled,
  onHoursChange,
  onMinutesChange,
  onSecondsChange
}: {
  label: string;
  hours: number;
  minutes: number;
  seconds: number;
  /** No date picked for this field yet — the segments are inert, so they say so. */
  disabled?: boolean;
  onHoursChange: (v: number) => void;
  onMinutesChange: (v: number) => void;
  onSecondsChange: (v: number) => void;
}) {
  const minutesRef = useRef<HTMLSpanElement>(null);
  const secondsRef = useRef<HTMLSpanElement>(null);

  return (
    <div className="flex items-center gap-1.5">
      <span
        className="text-10 font-medium shrink-0"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        {label}
      </span>
      {/* `border-control`, not `border`: this box is a form control standing beside the timezone
          `Select`, and the two borders have to be the same brightness. */}
      <div
        className="inline-flex items-center gap-px rounded-md border px-0.5"
        style={{
          borderColor: 'var(--color-border-control)',
          backgroundColor: 'var(--color-background-secondary)'
        }}
      >
        <TimeSegment
          ariaLabel={`${label} hours`}
          value={hours}
          max={23}
          disabled={disabled}
          onChange={onHoursChange}
          onNext={() =>
            minutesRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus()
          }
        />
        <span
          className="text-11 font-mono font-medium leading-none"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          :
        </span>
        <span ref={minutesRef}>
          <TimeSegment
            ariaLabel={`${label} minutes`}
            value={minutes}
            max={59}
            disabled={disabled}
            onChange={onMinutesChange}
            onNext={() =>
              secondsRef.current?.querySelector<HTMLElement>('[role="spinbutton"]')?.focus()
            }
          />
        </span>
        <span
          className="text-11 font-mono font-medium leading-none"
          style={{ color: 'var(--color-foreground-tertiary)' }}
        >
          :
        </span>
        <span ref={secondsRef}>
          <TimeSegment
            ariaLabel={`${label} seconds`}
            value={seconds}
            max={59}
            disabled={disabled}
            onChange={onSecondsChange}
          />
        </span>
      </div>
    </div>
  );
}

function PresetChip({
  label,
  active,
  onClick,
  variant = 'chip'
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  variant?: 'chip' | 'list';
}) {
  if (variant === 'list') {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          'w-full text-left px-2.5 py-1.5 rounded-md text-11 font-medium transition-colors',
          active
            ? 'text-primary bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)]'
            : 'text-foreground-secondary bg-transparent hover:text-foreground hover:bg-hover'
        )}
      >
        {label}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'px-2 py-0.5 rounded-md text-10 font-medium transition-colors border',
        active
          ? 'text-primary bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]'
          : 'text-foreground-secondary bg-background-secondary border-[var(--color-border-control)] hover:text-foreground hover:bg-hover'
      )}
    >
      {label}
    </button>
  );
}

function PresetSidebar<T extends { label: string }>({
  presets,
  activePreset,
  onSelect,
  variant = 'list',
  columns = 1
}: {
  presets: T[];
  activePreset: string | null;
  onSelect: (preset: T) => void;
  variant?: 'chip' | 'list';
  /**
   * How many preset columns to lay out.
   *
   * Range mode has twelve presets against a calendar block about six rows tall. One column would
   * either scroll, cutting a label mid-row, or be taller than the calendars beside it. Two columns
   * of six match their height. Single mode has seven presets and stays at one.
   */
  columns?: 1 | 2;
}) {
  return (
    /* `flex-1 min-w-0`, not `shrink-0`: the calendars beside it are a fixed 196px each, so this
       column takes up whatever the popover is wider than the content. */
    <div
      className="flex flex-col flex-1 min-w-0 pl-2 ml-2"
      style={{ borderLeft: '1px solid var(--color-border)' }}
    >
      <span
        className="text-10 font-mono uppercase mb-1 px-1"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        Quick select
      </span>
      <div
        className={cn('gap-0.5', columns === 2 ? 'grid grid-cols-2 items-start' : 'flex flex-col')}
      >
        {presets.map((p) => (
          <PresetChip
            key={p.label}
            label={p.label}
            active={activePreset === p.label}
            onClick={() => onSelect(p)}
            variant={variant}
          />
        ))}
      </div>
    </div>
  );
}

/** The popover's top row: one date or a range, the output format and the timezone. */
function ChoicesRow({ controller }: { controller: DateHelperController }) {
  const {
    mode,
    onModeChange,
    format,
    formats,
    onFormatChange,
    timezone,
    onTimezoneChange,
    timezoneOptions
  } = controller;
  return (
    <div className="flex items-center gap-1.5">
      <SegmentedGroup
        options={[
          { key: 'single' as Mode, label: 'Single' },
          { key: 'range' as Mode, label: 'Range' }
        ]}
        value={mode}
        onChange={onModeChange}
        ariaLabel="Date mode"
        testIdPrefix="date-helper-mode"
      />
      <div className="flex-1" />
      <SegmentedGroup
        options={formats.map((f) => ({ key: f.key as OutputFormat, label: f.label }))}
        value={format}
        onChange={onFormatChange}
        ariaLabel="Output format"
      />
      <div className="w-[110px]">
        <Select
          aria-label="Timezone"
          options={timezoneOptions}
          value={timezone}
          onChange={onTimezoneChange}
          selectSize="xs"
          disableFocusRing
          searchable
        />
      </div>
    </div>
  );
}

/** The calendars and the presets beside them: one calendar in single mode, two in range mode. */
function CalendarRow({ controller }: { controller: DateHelperController }) {
  const {
    mode,
    singleDate,
    onSingleDateSelect,
    onSingleMonthChange,
    range,
    onRangeFromSelect,
    onRangeToSelect,
    onRangeFromMonthChange,
    onRangeToMonthChange,
    displayMonth,
    displayMonthTo,
    singlePresets,
    rangePresets,
    activePreset,
    onApplySinglePreset,
    onApplyRangePreset
  } = controller;
  return mode === 'single' ? (
    <div className="flex">
      <div className="date-helper-calendar shrink-0">
        <DayPicker
          mode="single"
          captionLayout="dropdown"
          startMonth={NAV_START}
          endMonth={NAV_END}
          month={displayMonth ?? singleDate ?? startOfDay(new Date())}
          onMonthChange={onSingleMonthChange}
          selected={singleDate}
          onSelect={onSingleDateSelect}
          weekStartsOn={1}
          showOutsideDays
          components={{
            MonthsDropdown: ThemedMonthsDropdown,
            YearsDropdown: ThemedYearsDropdown
          }}
        />
      </div>
      <PresetSidebar
        presets={singlePresets}
        activePreset={activePreset}
        onSelect={onApplySinglePreset}
      />
    </div>
  ) : (
    <div className="flex">
      <div className="date-helper-calendar shrink-0">
        <DayPicker
          mode="single"
          captionLayout="dropdown"
          startMonth={NAV_START}
          endMonth={NAV_END}
          month={displayMonth ?? range?.from ?? startOfDay(new Date())}
          onMonthChange={onRangeFromMonthChange}
          selected={range?.from}
          onSelect={onRangeFromSelect}
          modifiers={{
            counterpart: range?.to ? [range.to] : [],
            inRange: (date: Date) => {
              if (!range?.from || !range?.to) return false;
              const t = startOfDay(date).getTime();
              const a = startOfDay(range.from).getTime();
              const b = startOfDay(range.to).getTime();
              return t > Math.min(a, b) && t < Math.max(a, b);
            }
          }}
          modifiersClassNames={RANGE_MODIFIERS_CLASS_NAMES}
          weekStartsOn={1}
          showOutsideDays
          components={{
            MonthsDropdown: ThemedMonthsDropdown,
            YearsDropdown: ThemedYearsDropdown
          }}
        />
      </div>
      <div
        className="date-helper-calendar shrink-0 pl-2 ml-2"
        style={{
          borderLeft: '1px solid var(--color-border)'
        }}
      >
        <DayPicker
          mode="single"
          captionLayout="dropdown"
          startMonth={NAV_START}
          endMonth={NAV_END}
          month={displayMonthTo ?? range?.to ?? startOfDay(new Date())}
          onMonthChange={onRangeToMonthChange}
          selected={range?.to}
          onSelect={onRangeToSelect}
          modifiers={{
            counterpart: range?.from ? [range.from] : [],
            inRange: (date: Date) => {
              if (!range?.from || !range?.to) return false;
              const t = startOfDay(date).getTime();
              const a = startOfDay(range.from).getTime();
              const b = startOfDay(range.to).getTime();
              return t > Math.min(a, b) && t < Math.max(a, b);
            }
          }}
          modifiersClassNames={RANGE_MODIFIERS_CLASS_NAMES}
          weekStartsOn={1}
          showOutsideDays
          components={{
            MonthsDropdown: ThemedMonthsDropdown,
            YearsDropdown: ThemedYearsDropdown
          }}
        />
      </div>
      <PresetSidebar
        presets={rangePresets}
        activePreset={activePreset}
        onSelect={onApplyRangePreset}
        columns={2}
      />
    </div>
  );
}

/** The time fields under the calendars, and the shortcuts that set them. */
function TimeRow({ controller }: { controller: DateHelperController }) {
  const { mode, onSetSingleTimeNow, onSetSingleTimeMidnight, onSetRangeAllDay, onSetRangeEndNow } =
    controller;
  return (
    <div
      className="flex items-center gap-2 pt-2"
      style={{ borderTop: '1px solid var(--color-border)' }}
    >
      {mode === 'single' ? (
        <TimeInput
          label="Time"
          hours={controller.singleHours}
          minutes={controller.singleMinutes}
          seconds={controller.singleSeconds}
          disabled={!controller.canEditSingleTime}
          onHoursChange={controller.onSingleHoursChange}
          onMinutesChange={controller.onSingleMinutesChange}
          onSecondsChange={controller.onSingleSecondsChange}
        />
      ) : (
        <>
          <TimeInput
            label="From"
            hours={controller.startHours}
            minutes={controller.startMinutes}
            seconds={controller.startSeconds}
            disabled={!controller.canEditStartTime}
            onHoursChange={controller.onStartHoursChange}
            onMinutesChange={controller.onStartMinutesChange}
            onSecondsChange={controller.onStartSecondsChange}
          />
          <span
            className="text-11 font-mono"
            style={{
              color: 'var(--color-foreground-tertiary)'
            }}
          >
            {'\u2013'}
          </span>
          <TimeInput
            label="To"
            hours={controller.endHours}
            minutes={controller.endMinutes}
            seconds={controller.endSeconds}
            disabled={!controller.canEditEndTime}
            onHoursChange={controller.onEndHoursChange}
            onMinutesChange={controller.onEndMinutesChange}
            onSecondsChange={controller.onEndSecondsChange}
          />
        </>
      )}

      <div className="flex-1" />

      <div className="flex items-center gap-0.5">
        {(mode === 'single'
          ? [
              { label: 'Now', action: onSetSingleTimeNow },
              {
                label: '00:00',
                action: onSetSingleTimeMidnight
              }
            ]
          : [
              { label: 'All day', action: onSetRangeAllDay },
              { label: 'Now', action: onSetRangeEndNow }
            ]
        ).map((s) => (
          <button
            type="button"
            key={s.label}
            onClick={s.action}
            className="px-1.5 py-0.5 rounded text-9 font-medium whitespace-nowrap transition-colors text-foreground-tertiary bg-transparent hover:text-foreground hover:bg-hover"
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const DateHelperView = memo(function DateHelperView({
  controller
}: {
  controller: DateHelperController;
}) {
  const {
    open,
    onToggleOpen,
    triggerRef,
    popoverRef,
    getPopoverStyle,
    outputCode,
    outputNote,
    outputSummary,
    outputSpan,
    copied,
    onCopy
  } = controller;

  return (
    <>
      <ToolbarButton
        ref={triggerRef}
        onClick={onToggleOpen}
        aria-expanded={open}
        data-testid="date-helper-btn"
        title="Date helper — generate MongoDB date expressions"
      >
        <MdCalendarMonth size={15} />
      </ToolbarButton>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="animate-popover-in fixed z-popover rounded-lg border"
            style={{
              ...getPopoverStyle(),
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)',
              backdropFilter: 'blur(12px)'
            }}
          >
            <div className="p-2.5 flex flex-col gap-2">
              <ChoicesRow controller={controller} />

              <CalendarRow controller={controller} />

              <TimeRow controller={controller} />

              <DateOutputPanel
                code={outputCode}
                summary={outputSummary}
                span={outputSpan}
                note={outputNote}
                copied={copied}
                onCopy={onCopy}
              />
            </div>
          </div>,
          document.body
        )}
    </>
  );
});
