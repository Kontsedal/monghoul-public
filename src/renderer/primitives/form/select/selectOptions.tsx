import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type { IconType } from 'react-icons';
import { MdCheck } from 'react-icons/md';

export interface SelectOption {
  value: string;
  label: string;
  color?: string;
  description?: string;
  /**
   * An icon before the label, in the list and the trigger; not an emoji (`guides/ui-guide.md`).
   */
  icon?: IconType;
  /** Shown but not choosable; `description` says why, and the arrows skip it. */
  disabled?: boolean;
  /** A group caption, drawn above each run of the group; callers order by group. */
  group?: string;
  /** A short fact drawn at the right of the option, such as "4 values" beside a field. */
  hint?: string;
  /** The label is an identifier, such as a field path: the list and the trigger set it in mono. */
  mono?: boolean;
}

/**
 * An option row. The chosen one is `bg-selection` with the check mark, and its label stays
 * `text-foreground`: primary on the selection ground measures under 4.5:1 in five built-in themes
 * (`guides/ui-guide.md`). `themeContrast.client.test.ts` reads this recipe and measures the pair.
 */
export const selectOptionRow = cva(
  'flex items-center justify-between px-3 py-2 text-xs cursor-pointer',
  {
    variants: {
      selected: { true: 'bg-selection text-foreground', false: 'text-foreground hover:bg-hover' }
    },
    defaultVariants: { selected: false }
  }
);

/**
 * The description and the hint of an option. On the chosen row they take the label's colour: the
 * dimmer tiers on the selection ground fall to 2.75:1 in Midnight Ocean. Size keeps them second.
 */
export const selectOptionDetail = cva('text-10', {
  variants: { selected: { true: 'text-foreground', false: 'text-foreground-tertiary' } },
  defaultVariants: { selected: false }
});

/** The element ID of an option, for the `aria-activedescendant` of the field with the focus. */
export const selectOptionId = (listId: string, value: string) =>
  `${listId}-${encodeURIComponent(value)}`;

interface SelectOptionsProps {
  id: string;
  options: SelectOption[];
  value: string | undefined;
  /** The option the search box's arrows are on; Enter chooses it. */
  activeValue: string | undefined;
  'aria-label': string | undefined;
  'aria-labelledby': string | undefined;
  emptyText: string;
  onSelect: (value: string) => void;
  testId: string | undefined;
}

/**
 * The list of an open `Select`.
 *
 * div rather than ul/li: `ul[role=listbox]` is the APG markup but Biome's
 * noNoninteractiveElementToInteractiveRole rejects it, and a div carries the same
 * roles with the same semantics and no suppression.
 */
export function SelectOptions({
  id,
  options,
  value,
  activeValue,
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
  emptyText,
  onSelect,
  testId
}: SelectOptionsProps) {
  return (
    <div
      id={id}
      role="listbox"
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      className="max-h-60 overflow-y-auto py-1"
    >
      {options.map((option, index) => {
        const isSelected = option.value === value;
        const caption =
          option.group !== undefined && option.group !== options[index - 1]?.group
            ? option.group
            : null;
        return [
          caption !== null && (
            <div
              key={`group-${caption}`}
              role="presentation"
              className="px-3 pt-2 pb-1 text-10 font-mono uppercase text-foreground-tertiary"
            >
              {caption}
            </div>
          ),
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keys are handled by the trigger, or by the search box when there is one. An option is never focused, so a handler here could not fire.
          <div
            key={option.value}
            id={selectOptionId(id, option.value)}
            role="option"
            tabIndex={-1}
            aria-selected={isSelected}
            aria-disabled={option.disabled || undefined}
            onClick={() => onSelect(option.value)}
            className={cn(
              selectOptionRow({ selected: isSelected }),
              option.value === activeValue && 'ring-1 ring-inset ring-primary',
              option.disabled && 'cursor-not-allowed text-foreground-tertiary hover:bg-transparent'
            )}
            /* The list is portalled, so callers need a whole id: select plus value. */
            data-testid={testId ? `${testId}-option-${option.value}` : undefined}
          >
            {/* The `title` gives back a long option the row cuts off, as the trigger's
                        does for the chosen one. */}
            <div className="flex items-center gap-2 truncate" title={option.label}>
              {option.color && (
                <div
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: option.color }}
                />
              )}
              {option.icon && (
                <option.icon size={14} className="shrink-0 text-foreground-tertiary" aria-hidden />
              )}
              <div className="flex flex-col min-w-0">
                <span className={cn('font-medium truncate', option.mono && 'font-mono')}>
                  {option.label}
                </span>
                {option.description && (
                  <span className={selectOptionDetail({ selected: isSelected })}>
                    {option.description}
                  </span>
                )}
              </div>
            </div>
            {option.hint && (
              <span
                className={cn(
                  'shrink-0 ml-4 whitespace-nowrap',
                  selectOptionDetail({ selected: isSelected })
                )}
                title={option.hint}
              >
                {option.hint}
              </span>
            )}
            {isSelected && <MdCheck className="shrink-0 ml-2 text-primary" size={14} />}
          </div>
        ];
      })}
      {options.length === 0 && (
        <div className="px-3 py-2 text-xs text-center italic text-foreground-tertiary">
          {emptyText}
        </div>
      )}
    </div>
  );
}
