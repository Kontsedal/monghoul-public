import { useFormFieldLabelId } from '@renderer/primitives/layout/formSection/formFieldContext';
import { cva } from 'class-variance-authority';
import React, { useId } from 'react';
import type { IconType } from 'react-icons';

/**
 * Pick one of two to four options as a row of segments; `tiles` and `wrapped` are other layouts of
 * the same keyboard model. The chosen paint is `--color-selection` behind the foreground. Each
 * segment is an `sr-only` radio with a label box, so the browser gives one tab stop and arrows.
 */

/** One segment. `K` is the caller's own key type, which is a number for two call sites. */
export interface SegmentedOption<K extends string | number> {
  key: K;
  /** The visible words, and the accessible name — see `labelClass`. */
  label: string;
  /** Drawn before the label at 13px, per `queryToolbar.view.tsx`: 13px beside a label. */
  icon?: IconType;
  /** Hides the visible label at a width, keeping the icon; the input keeps `aria-label`. */
  labelClass?: string;
  /**
   * After the label and outside the accessible name, so it must repeat something shown elsewhere.
   */
  badge?: React.ReactNode;
  /** Overrides `${testIdPrefix}-${key}`, for a hook keyed on something other than the key. */
  testId?: string;
  /**
   * `layout="tiles"` only: a picture of what the option does, drawn above the label. The one in
   * the app is the New theme form's style tile, a small theme painted in that style.
   */
  preview?: React.ReactNode;
  /** The tooltip. A tile's label is one word, so this is where its sentence goes. */
  description?: string;
  /** Disables one segment; pass a `description`, since the tooltip says why. */
  disabled?: boolean;
}

export interface SegmentedGroupProps<K extends string | number> {
  options: readonly SegmentedOption<K>[];
  value: K;
  onChange: (key: K) => void;
  /** The 24 / 28 / 36 height ladder, shared with `Button`, `Input` and `Select`. */
  size?: 'xs' | 'sm' | 'md';
  /** Segments share the group's width equally and the group fills its container. */
  fill?: boolean;
  /** Takes the whole group out of reach — a group waiting on a write in flight. */
  disabled?: boolean;
  /** Names the set for assistive tech: "Monitor view", "Profiling level". Pass one. */
  ariaLabel?: string;
  /** Gives each segment a `<prefix>-<key>` testid, so a scene can drive the group. */
  testIdPrefix?: string;
  className?: string;
  /**
   * `segments` for two to four; `tiles` for up to six pictures; `wrapped` for long names that wrap.
   */
  layout?: 'segments' | 'tiles' | 'wrapped';
}

/** The ring a segment, a tile or a wrapped box shows while its radio holds keyboard focus. */
const FOCUS_RING =
  '[input:focus-visible+&]:[box-shadow:inset_0_0_0_1.5px_var(--color-border-focus)]';

const group = cva('rounded-md border overflow-hidden border-[var(--color-border-control)]', {
  variants: {
    size: { xs: 'h-6', sm: 'h-7', md: 'h-9' },
    /*
     * `shrink-0` by default, so a flex row cannot clip the last label; `labelClass` sheds labels
     * instead.
     */
    fill: { true: 'flex w-full', false: 'inline-flex shrink-0' },
    /* `pointer-events-none` as well as each input's own `disabled`, so the hover below cannot fire
       on a group nobody can operate. One class on one element replaces a `peer-disabled:` arm on
       every segment. */
    disabled: { true: 'opacity-50 pointer-events-none', false: '' }
  },
  defaultVariants: { size: 'xs', fill: false, disabled: false }
});

const segment = cva(
  'h-full inline-flex items-center justify-center gap-1 font-medium whitespace-nowrap transition-colors ' +
    FOCUS_RING,
  {
    variants: {
      /* The type comes off `Button`'s ladder. The horizontal padding is the segment's own and is
         wider than a button's, because a segment reads as a region rather than as a label. */
      size: { xs: 'px-2 text-10', sm: 'px-3 text-10', md: 'px-3 text-12' },
      chosen: {
        true: 'bg-selection text-foreground',
        /* The field surface, so a group standing beside an `Input` shares its ground
           (`form/fieldSurface.ts`). The hover is on the UNCHOSEN side only: a hover on the chosen
           segment would promise that clicking it does something. */
        false: 'bg-background-secondary text-foreground-secondary'
      },
      fill: { true: 'flex-1', false: '' },
      /* One segment out of reach. No `pointer-events-none`, as the disabled group has, because
         the tooltip that says why is on this box and has to answer the pointer. */
      unavailable: { true: 'opacity-50 cursor-not-allowed', false: 'cursor-pointer' }
    },
    /* The hover lives here rather than on `chosen: false`, so an unavailable segment has none. Two
       classes that set one property on one box are settled by stylesheet order, not by class
       order, which is also why `cursor-pointer` is a variant and not in the base. */
    compoundVariants: [
      { chosen: false, unavailable: false, className: 'hover:bg-hover hover:text-foreground' }
    ],
    defaultVariants: { size: 'xs', chosen: false, fill: false, unavailable: false }
  }
);

/* `auto-fill` over a 56px floor: five tiles fit a 380px drawer and wrap as it narrows. */
const tileGrid = cva('grid gap-1.5 grid-cols-[repeat(auto-fill,minmax(56px,1fr))]', {
  variants: { disabled: { true: 'opacity-50 pointer-events-none', false: '' } },
  defaultVariants: { disabled: false }
});

/* A tile shows the chosen wash as a 4px frame round its preview. */
const tile = cva(
  'min-w-0 flex flex-col gap-1 p-1 rounded-md text-10 font-medium cursor-pointer transition-colors ' +
    FOCUS_RING,
  {
    variants: {
      chosen: {
        true: 'bg-selection text-foreground',
        false: 'text-foreground-secondary hover:bg-hover hover:text-foreground'
      }
    },
    defaultVariants: { chosen: false }
  }
);

/* Each wrapped box carries its own edge, so nothing depends on a clipping parent. */
const wrappedGroup = cva('flex flex-wrap gap-1 min-w-0', {
  variants: { disabled: { true: 'opacity-50 pointer-events-none', false: '' } },
  defaultVariants: { disabled: false }
});

/* A wrapped box is a segment with its own border; its height is a minimum, so labels can wrap. */
const wrappedSegment = cva(
  'min-w-0 max-w-full inline-flex items-center justify-center gap-1 rounded-md border border-[var(--color-border-control)] py-0.5 text-center font-medium [overflow-wrap:anywhere] transition-colors ' +
    FOCUS_RING,
  {
    variants: {
      size: { xs: 'min-h-6 px-2 text-10', sm: 'min-h-7 px-3 text-10', md: 'min-h-9 px-3 text-12' },
      chosen: {
        true: 'bg-selection text-foreground',
        false: 'bg-background-secondary text-foreground-secondary'
      },
      unavailable: { true: 'opacity-50 cursor-not-allowed', false: 'cursor-pointer' }
    },
    compoundVariants: [
      { chosen: false, unavailable: false, className: 'hover:bg-hover hover:text-foreground' }
    ],
    defaultVariants: { size: 'xs', chosen: false, unavailable: false }
  }
);

export function SegmentedGroup<K extends string | number>({
  options,
  value,
  onChange,
  size = 'xs',
  fill = false,
  disabled = false,
  ariaLabel,
  testIdPrefix,
  className,
  layout = 'segments'
}: SegmentedGroupProps<K>) {
  const tiles = layout === 'tiles';
  const wrapped = layout === 'wrapped';
  /** One radio name per instance, or arrows would walk between two groups in one toolbar. */
  const name = useId();
  // With no `ariaLabel`, the label of the `FormField` around the group names it.
  const formFieldLabelId = useFormFieldLabelId();

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel === undefined ? formFieldLabelId : undefined}
      className={[
        tiles
          ? tileGrid({ disabled })
          : wrapped
            ? wrappedGroup({ disabled })
            : group({ size, fill, disabled }),
        className
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {options.map((option) => {
        const chosen = option.key === value;
        const Icon = option.icon;
        const id = `${name}-${option.key}`;
        return (
          /*
           * The input precedes its label as a sibling, so `input:focus-visible + label` rings only
           * that box.
           */
          <React.Fragment key={option.key}>
            <input
              id={id}
              type="radio"
              name={name}
              value={String(option.key)}
              checked={chosen}
              disabled={disabled || option.disabled}
              onChange={() => onChange(option.key)}
              aria-label={option.label}
              data-testid={
                option.testId ?? (testIdPrefix ? `${testIdPrefix}-${option.key}` : undefined)
              }
              className="sr-only"
            />
            {tiles ? (
              <label htmlFor={id} title={option.description} className={tile({ chosen })}>
                {option.preview}
                <span className="truncate text-center" title={option.label}>
                  {option.label}
                </span>
              </label>
            ) : (
              <label
                htmlFor={id}
                title={option.description}
                className={
                  wrapped
                    ? wrappedSegment({ size, chosen, unavailable: option.disabled ?? false })
                    : segment({ size, chosen, fill, unavailable: option.disabled ?? false })
                }
              >
                {Icon && <Icon size={13} className="shrink-0" />}
                <span className={option.labelClass}>{option.label}</span>
                {option.badge}
              </label>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
