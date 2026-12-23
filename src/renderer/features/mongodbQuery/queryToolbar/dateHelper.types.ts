import type {
  ChoiceOption,
  DayRange,
  ElementRef,
  PopoverStyle
} from '@renderer/platform/viewTypes';

export type Mode = 'single' | 'range';
/** A key of the engine's formats (`DATE_FORMATS`): `newDate`, `timestamptz`, ... */
export type OutputFormat = string;

export interface SinglePreset {
  label: string;
  getDate: () => Date;
}

export interface RangePreset {
  label: string;
  getRange: () => { start: Date; end: Date };
}

export type DateHelperController = {
  // Popover
  open: boolean;
  onToggleOpen: () => void;
  triggerRef: ElementRef<HTMLButtonElement | null>;
  popoverRef: ElementRef<HTMLDivElement | null>;
  getPopoverStyle: () => PopoverStyle;

  // Mode & format
  mode: Mode;
  onModeChange: (v: Mode) => void;
  format: OutputFormat;
  /** The engine's output choices: MongoDB's Date() and ISODate(), or a SQL engine's. */
  formats: readonly { key: OutputFormat; label: string; note?: string }[];
  onFormatChange: (v: OutputFormat) => void;

  // Timezone
  timezone: string;
  onTimezoneChange: (v: string) => void;
  timezoneOptions: ChoiceOption[];

  // Single mode
  singleDate: Date | undefined;
  onSingleDateSelect: (date: Date | undefined) => void;
  singleHours: number;
  singleMinutes: number;
  singleSeconds: number;
  onSingleHoursChange: (v: number) => void;
  onSingleMinutesChange: (v: number) => void;
  onSingleSecondsChange: (v: number) => void;

  // Range mode
  range: DayRange | undefined;
  onRangeFromSelect: (date: Date | undefined) => void;
  onRangeToSelect: (date: Date | undefined) => void;
  startHours: number;
  startMinutes: number;
  startSeconds: number;
  endHours: number;
  endMinutes: number;
  endSeconds: number;
  onStartHoursChange: (v: number) => void;
  onStartMinutesChange: (v: number) => void;
  onStartSecondsChange: (v: number) => void;
  onEndHoursChange: (v: number) => void;
  onEndMinutesChange: (v: number) => void;
  onEndSecondsChange: (v: number) => void;

  // Calendar display months
  displayMonth: Date | undefined;
  displayMonthTo: Date | undefined;
  onDisplayMonthChange: (month: Date) => void;
  onDisplayMonthToChange: (month: Date) => void;

  // Presets
  singlePresets: SinglePreset[];
  rangePresets: RangePreset[];
  activePreset: string | null;
  onApplySinglePreset: (preset: SinglePreset) => void;
  onApplyRangePreset: (preset: RangePreset) => void;

  // Output
  /**
   * Whether each set of time fields has a date to belong to. With nothing picked the output
   * reads "// Select a date" and the numbers beside it would do nothing, so the spinners are
   * disabled.
   */
  canEditSingleTime: boolean;
  canEditStartTime: boolean;
  canEditEndTime: boolean;
  outputCode: string;
  /** The line under the output: how the server compares the value or moves it; `null` for none. */
  outputNote: string | null;
  /** The same instant in the chosen zone, in words. `null` when nothing is picked. */
  outputSummary: string | null;
  /** How long a range lasts. `null` in single mode and on an incomplete range. */
  outputSpan: string | null;
  copied: boolean;
  onCopy: () => void;

  // Quick time shortcuts
  onSetSingleTimeNow: () => void;
  onSetSingleTimeMidnight: () => void;
  onSetRangeAllDay: () => void;
  onSetRangeEndNow: () => void;

  // Calendar year-change handlers
  onSingleMonthChange: (month: Date) => void;
  onRangeFromMonthChange: (month: Date) => void;
  onRangeToMonthChange: (month: Date) => void;
};
