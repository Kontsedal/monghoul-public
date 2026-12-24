/**
 * Themed components for react-day-picker's month/year selectors.
 * MonthsDropdown uses Select, YearsDropdown uses a text field — 1800-2200 is 401 options, which
 * is a list nobody scrolls, so the year is typed. Both are the shared primitive at `xs`, so the
 * caption row reads as one pair of controls rather than a dropdown next to a differently-shaped
 * box.
 * Pass via `components={{ MonthsDropdown: ThemedMonthsDropdown, YearsDropdown: ThemedYearsDropdown }}`.
 */

import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { setPendingYearChange } from '@renderer/utils/pendingYearChange';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { DropdownProps } from 'react-day-picker';

export function ThemedMonthsDropdown({ options, value, onChange, disabled }: DropdownProps) {
  const selectOptions = useMemo(
    () =>
      (options ?? [])
        .filter((o) => !o.disabled)
        .map((o) => ({ value: String(o.value), label: o.label })),
    [options]
  );

  return (
    <Select
      value={String(value ?? '')}
      onChange={(val) => {
        const syntheticEvent = {
          target: { value: val }
        } as React.ChangeEvent<HTMLSelectElement>;
        onChange?.(syntheticEvent);
      }}
      options={selectOptions}
      disabled={disabled}
      selectSize="xs"
      disableFocusRing
    />
  );
}

export function ThemedYearsDropdown({ value, onChange, disabled }: DropdownProps) {
  const [localValue, setLocalValue] = useState(String(value ?? ''));
  const prevValueRef = useRef(value);

  // Sync from external changes (e.g. preset navigation)
  if (value !== prevValueRef.current) {
    prevValueRef.current = value;
    setLocalValue(String(value ?? ''));
  }

  const commit = useCallback(
    (raw: string) => {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 9999) {
        setPendingYearChange({ from: value as number, to: n });
        const syntheticEvent = {
          target: { value: String(n) }
        } as React.ChangeEvent<HTMLSelectElement>;
        onChange?.(syntheticEvent);
      } else {
        setLocalValue(String(value ?? ''));
      }
    },
    [onChange, value]
  );

  return (
    <Input
      type="text"
      inputMode="numeric"
      aria-label="Year"
      value={localValue}
      onChange={(e) => {
        const raw = e.target.value.replace(/\D/g, '').slice(0, 4);
        setLocalValue(raw);
        if (raw.length === 4) commit(raw);
      }}
      onBlur={() => commit(localValue)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(localValue);
          (e.target as HTMLInputElement).blur();
        }
      }}
      disabled={disabled}
      inputSize="xs"
      wrapperClassName="w-[46px] shrink-0"
      className="font-medium text-center"
    />
  );
}
