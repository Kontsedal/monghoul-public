/**
 * A TTL typed as a whole number and a unit: Set TTL's form and New
 * Key's form. The unit select sits beside the number and keeps its width. `RedisTtlPresets` are
 * the common TTLs as buttons, which fill the number and the unit.
 */
import type { RedisTtlUnit } from '@renderer/features/redis/keyActions/redisBrowser.keyWrites';
import { Button } from '@renderer/primitives/form/button';
import { Input } from '@renderer/primitives/form/input';
import { Select } from '@renderer/primitives/form/select';
import { useId } from 'react';

const UNITS: { value: RedisTtlUnit; label: string }[] = [
  { value: 'seconds', label: 'Seconds' },
  { value: 'minutes', label: 'Minutes' },
  { value: 'hours', label: 'Hours' },
  { value: 'days', label: 'Days' }
];

export function RedisTtlField({
  label,
  amount,
  unit,
  onAmount,
  onUnit,
  onEscape,
  error,
  autoFocus = false
}: {
  label: string;
  amount: string;
  unit: RedisTtlUnit;
  onAmount(text: string): void;
  onUnit(unit: RedisTtlUnit): void;
  /** Escape in the number or on the closed unit select. */
  onEscape(): void;
  /** A refusal of the TTL, under the number. */
  error?: string | undefined;
  autoFocus?: boolean;
}) {
  const errorId = useId();
  return (
    // The words go under the row, so the unit select stays level with the number.
    <div className="flex flex-col gap-1 min-w-0">
      <div className="flex items-end gap-1.5 min-w-0">
        <div className="w-40 min-w-0">
          <Input
            label={label}
            inputSize="xs"
            inputMode="numeric"
            placeholder="1 second to 10 years"
            value={amount}
            invalid={error !== undefined}
            aria-describedby={error === undefined ? undefined : errorId}
            autoFocus={autoFocus}
            onChange={(event) => onAmount(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') onEscape();
            }}
          />
        </div>
        <Select
          options={UNITS}
          value={unit}
          onChange={(value) => onUnit(value as RedisTtlUnit)}
          selectSize="xs"
          className="w-24 shrink-0"
          aria-label={`${label} unit`}
          onEscape={onEscape}
        />
      </div>
      {error === undefined ? null : (
        <p id={errorId} className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** The common TTLs: a click fills the number and the unit, which the user can still change. */
const PRESETS: { label: string; amount: string; unit: RedisTtlUnit }[] = [
  { label: '5 min', amount: '5', unit: 'minutes' },
  { label: '1 hour', amount: '1', unit: 'hours' },
  { label: '1 day', amount: '1', unit: 'days' },
  { label: '7 days', amount: '7', unit: 'days' }
];

export function RedisTtlPresets({ onPick }: { onPick(amount: string, unit: RedisTtlUnit): void }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws its own box and legend. This is a row of buttons with a name, which role=group gives it.
    <div role="group" aria-label="Common TTLs" className="flex flex-wrap gap-1.5">
      {/* A preset is an action that fills the fields, not a choice that stays: the number and
          the unit beside it show what is set. */}
      {PRESETS.map((one) => (
        <Button
          key={one.label}
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => onPick(one.amount, one.unit)}
        >
          {one.label}
        </Button>
      ))}
    </div>
  );
}
