/**
 * Unwraps `dateHelperController`'s signals into the plain-value `DateHelperController` and owns
 * what is React's: the trigger and popover refs, `getPopoverStyle` (it reads the trigger's rect),
 * and the document's outside-click and Escape listeners. The outside-click listener attaches after
 * `setTimeout(0)`, so the opening click does not close it, and it is portal-aware.
 *
 * `DateHelperView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` array; `dateHelper.bridge.client.test.tsx` fails when one is dropped. `open`, `copied`,
 * `displayMonth` and `displayMonthTo` always move alone. The format and the nine time values also
 * move alone when the date is cleared (re-clicking the selected day in react-day-picker's single
 * mode clears it), because `outputCode` then returns its placeholder without reading them.
 */
import { useValue } from '@kontsedal/olas-react';
import type { DateHelperApi } from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.controller';
import type {
  DateHelperController,
  Mode,
  OutputFormat,
  RangePreset,
  SinglePreset
} from '@renderer/features/mongodbQuery/queryToolbar/dateHelper.types';
import type { PopoverStyle } from '@renderer/platform/viewTypes';
import { useEffect, useMemo, useRef } from 'react';

export function useDateHelperBridge(api: DateHelperApi): DateHelperController {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const open = useValue(api.open);
  const mode = useValue(api.mode);
  const format = useValue(api.format);
  const timezone = useValue(api.timezone);
  const timezoneOptions = useValue(api.timezoneOptions);
  const copied = useValue(api.copied);
  const activePreset = useValue(api.activePreset);
  const singleDate = useValue(api.singleDate);
  const singleHours = useValue(api.singleHours);
  const singleMinutes = useValue(api.singleMinutes);
  const singleSeconds = useValue(api.singleSeconds);
  const range = useValue(api.range);
  const startHours = useValue(api.startHours);
  const startMinutes = useValue(api.startMinutes);
  const startSeconds = useValue(api.startSeconds);
  const endHours = useValue(api.endHours);
  const endMinutes = useValue(api.endMinutes);
  const endSeconds = useValue(api.endSeconds);
  const displayMonth = useValue(api.displayMonth);
  const displayMonthTo = useValue(api.displayMonthTo);
  const singlePresets = useValue(api.singlePresets);
  const rangePresets = useValue(api.rangePresets);
  const outputCode = useValue(api.outputCode);
  const outputNote = useValue(api.outputNote);
  const outputSummary = useValue(api.outputSummary);
  const outputSpan = useValue(api.outputSpan);
  const canEditSingleTime = useValue(api.canEditSingleTime);
  const canEditStartTime = useValue(api.canEditStartTime);
  const canEditEndTime = useValue(api.canEditEndTime);
  const popoverWidth = useValue(api.popoverWidth);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      // Did the click land in a sibling portal (e.g. a Select dropdown)?
      const bodyChildren = document.body.children;
      for (let i = 0; i < bodyChildren.length; i++) {
        const child = bodyChildren[i] as HTMLElement;
        if (child === popoverRef.current) continue;
        if (child.contains(target) && child.style.position === 'fixed') return;
      }
      api.close();
    };
    const tid = setTimeout(() => document.addEventListener('mousedown', handler), 0);
    return () => {
      clearTimeout(tid);
      document.removeEventListener('mousedown', handler);
    };
  }, [open, api]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') api.close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open, api]);

  return useMemo<DateHelperController>(
    () => ({
      open,
      onToggleOpen: () => api.toggle(),
      triggerRef,
      popoverRef,
      /**
       * Place the popover on the side with more room, and cap its height to that side so it scrolls
       * inside. A fixed threshold fails: the default window is 670px tall and the range popover
       * about 560px.
       */
      getPopoverStyle: (): PopoverStyle => {
        if (!triggerRef.current) return { left: 0, top: 0 };
        const rect = triggerRef.current.getBoundingClientRect();
        // Never wider or taller than the window, whichever side it opens on. Range mode is 640px
        // against a default window of 900, and the window has no minimum size — so both axes are
        // clamped and the box scrolls inside itself rather than running off the screen.
        const width = Math.min(popoverWidth, window.innerWidth - 16);
        let left = rect.left + rect.width / 2 - width / 2;
        left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
        const spaceBelow = window.innerHeight - rect.bottom - 14;
        const spaceAbove = rect.top - 14;
        const above = spaceAbove > spaceBelow;
        return {
          left,
          top: above ? rect.top - 6 : rect.bottom + 6,
          transform: above ? 'translateY(-100%)' : undefined,
          width,
          maxHeight: Math.max(240, above ? spaceAbove : spaceBelow),
          overflow: 'auto'
        };
      },

      mode,
      onModeChange: (v: Mode) => api.setMode(v),
      format,
      formats: api.formats,
      onFormatChange: (v: OutputFormat) => api.setFormat(v),

      timezone,
      onTimezoneChange: (v: string) => api.setTimezone(v),
      timezoneOptions,

      singleDate,
      onSingleDateSelect: (date: Date | undefined) => api.selectSingleDate(date),
      singleHours,
      singleMinutes,
      singleSeconds,
      onSingleHoursChange: (v: number) => api.setSingleHours(v),
      onSingleMinutesChange: (v: number) => api.setSingleMinutes(v),
      onSingleSecondsChange: (v: number) => api.setSingleSeconds(v),

      range,
      onRangeFromSelect: (date: Date | undefined) => api.selectRangeFrom(date),
      onRangeToSelect: (date: Date | undefined) => api.selectRangeTo(date),
      startHours,
      startMinutes,
      startSeconds,
      endHours,
      endMinutes,
      endSeconds,
      onStartHoursChange: (v: number) => api.setStartHours(v),
      onStartMinutesChange: (v: number) => api.setStartMinutes(v),
      onStartSecondsChange: (v: number) => api.setStartSeconds(v),
      onEndHoursChange: (v: number) => api.setEndHours(v),
      onEndMinutesChange: (v: number) => api.setEndMinutes(v),
      onEndSecondsChange: (v: number) => api.setEndSeconds(v),

      displayMonth,
      displayMonthTo,
      onDisplayMonthChange: (month: Date) => api.setDisplayMonth(month),
      onDisplayMonthToChange: (month: Date) => api.setDisplayMonthTo(month),

      singlePresets,
      rangePresets,
      activePreset,
      onApplySinglePreset: (preset: SinglePreset) => api.applySinglePreset(preset),
      onApplyRangePreset: (preset: RangePreset) => api.applyRangePreset(preset),

      outputCode,
      outputNote,
      outputSummary,
      outputSpan,
      canEditSingleTime,
      canEditStartTime,
      canEditEndTime,
      copied,
      onCopy: () => api.copy(),

      onSetSingleTimeNow: () => api.setSingleTimeNow(),
      onSetSingleTimeMidnight: () => api.setSingleTimeMidnight(),
      onSetRangeAllDay: () => api.setRangeAllDay(),
      onSetRangeEndNow: () => api.setRangeEndNow(),

      onSingleMonthChange: (month: Date) => api.singleMonthChange(month),
      onRangeFromMonthChange: (month: Date) => api.rangeFromMonthChange(month),
      onRangeToMonthChange: (month: Date) => api.rangeToMonthChange(month)
    }),
    [
      api,
      open,
      mode,
      canEditSingleTime,
      canEditStartTime,
      canEditEndTime,
      format,
      timezone,
      timezoneOptions,
      copied,
      activePreset,
      singleDate,
      singleHours,
      singleMinutes,
      singleSeconds,
      range,
      startHours,
      startMinutes,
      startSeconds,
      endHours,
      endMinutes,
      endSeconds,
      displayMonth,
      displayMonthTo,
      singlePresets,
      rangePresets,
      outputCode,
      outputNote,
      outputSummary,
      outputSpan,
      popoverWidth
    ]
  );
}
