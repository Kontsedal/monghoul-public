import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { useFormFieldLabelId } from '@renderer/primitives/layout/formSection/formFieldContext';
import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdExpandMore } from 'react-icons/md';
import { type SelectOption, SelectOptions, selectOptionId } from './selectOptions';
import { useDropdownPosition } from './useDropdownPosition';

export { type SelectOption, selectOptionDetail, selectOptionRow } from './selectOptions';

type SelectSize = 'xs' | 'sm' | 'md';

interface SelectProps {
  options: SelectOption[];
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
  /**
   * Classes for the trigger: `className` reaches only the wrapper. For a panel with its own field
   * surface, such as the edit row; `cn()` lets a `bg-*` or `border-*` replace the recipe's.
   */
  triggerClassName?: string;
  disabled?: boolean;
  label?: string;
  direction?: 'up' | 'down';
  selectSize?: SelectSize;
  /** `ghost` has no fill or edge until hovered or open, for a value mostly read in place. */
  variant?: 'field' | 'ghost';
  disableFocusRing?: boolean;
  searchable?: boolean;
  /** Focus on mount, after the commit, so it beats a native `autoFocus` in the same commit. */
  autoFocus?: boolean;
  /** Open on mount, for a control the user just asked for. */
  defaultOpen?: boolean;
  /** Escape on the closed trigger, for a form closed by Escape from any field. */
  onEscape?: () => void;
  'aria-label'?: string;
  'data-testid'?: string;
}

const trigger = cva('flex items-center justify-between w-full rounded-md border', {
  variants: {
    look: { field: 'bg-background-secondary', ghost: 'bg-transparent' },
    size: {
      // One family for the ladder, matching `Input`'s size of the same name. See its header.
      xs: 'h-6 px-1.5 text-10',
      sm: 'h-7 px-2 text-10',
      md: 'h-9 px-3 text-12'
    },
    state: {
      disabled: 'opacity-50 cursor-not-allowed border-border',
      open: 'cursor-pointer border-primary',
      idle: 'cursor-pointer border-[var(--color-border-control)] hover:bg-hover hover:border-border-hover'
    },
    ring: { true: 'ring-1 ring-primary', false: '' }
  },
  compoundVariants: [
    {
      look: 'ghost',
      state: 'idle',
      className: 'border-transparent hover:border-[var(--color-border-control)] hover:bg-background'
    }
  ],
  defaultVariants: { look: 'field', size: 'md', state: 'idle', ring: false }
});

export const Select: React.FC<SelectProps> = ({
  options,
  value,
  onChange,
  placeholder = 'Select an option',
  className = '',
  triggerClassName,
  disabled = false,
  label,
  direction = 'down',
  selectSize = 'md',
  variant = 'field',
  disableFocusRing = false,
  searchable = false,
  autoFocus = false,
  defaultOpen = false,
  onEscape,
  'aria-label': ariaLabel,
  'data-testid': dataTestId
}) => {
  const labelId = useId();
  const listboxId = useId();
  // The name of the trigger and of its list: the caller's `label` or `aria-label`, or else the
  // label of the `FormField` around the select.
  const formFieldLabelId = useFormFieldLabelId();
  const labelledBy = label ? labelId : ariaLabel === undefined ? formFieldLabelId : undefined;
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [searchQuery, setSearchQuery] = useState('');
  /** The option the search box's arrows are on. */
  const [activeValue, setActiveValue] = useState<string>();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const dropdownPosition = useDropdownPosition({
    isOpen,
    direction,
    optionCount: options.length,
    containerRef,
    triggerRef,
    dropdownRef
  });

  /** Close, and give the focus back to the trigger when the list or its search box held it. */
  const close = () => {
    if (dropdownRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
    setIsOpen(false);
  };

  // On mount only: a later change of `autoFocus` does not move the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a value READ as a guard; tracking it would focus the trigger again whenever the prop turns true after mount.
  useEffect(() => {
    if (autoFocus) triggerRef.current?.focus();
  }, []);

  // An open list takes Escape before the modal around it (`keybindings/escapeClaims.ts`). The
  // two `Escape` branches below stay for a select rendered with no keybinding dispatcher.
  useEscapeClaim(isOpen, () => {
    close();
    return true;
  });

  const selectedOption = options.find((opt) => opt.value === value);

  const filteredOptions =
    searchable && searchQuery
      ? options.filter(
          (opt) =>
            opt.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
            opt.value.toLowerCase().includes(searchQuery.toLowerCase())
        )
      : options;

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    // Use a small delay to avoid immediate closure
    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Focus search input when dropdown opens
  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      setActiveValue(undefined);
      return;
    }
    if (!searchable) return;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [isOpen, searchable]);

  const handleSelect = (optionValue: string) => {
    if (disabled) return;
    if (options.find((opt) => opt.value === optionValue)?.disabled) return;
    onChange?.(optionValue);
    close();
  };

  /** The next option that can be chosen, wrapping, and none if every one is disabled. */
  const optionFrom = (list: SelectOption[], from: string | undefined, step: 1 | -1) => {
    const current = list.findIndex((opt) => opt.value === from);
    // None yet: down starts before the first option and up after the last.
    const start = current === -1 && step === -1 ? list.length : current;
    for (let n = 1; n <= list.length; n++) {
      const next = list[(start + step * n + list.length * 2) % list.length];
      if (next && !next.disabled) return next.value;
    }
    return undefined;
  };

  /**
   * The search box keeps the focus and its arrows move over the matches, so a filtered list is
   * worked by keyboard. Enter chooses the marked match, or the only one.
   */
  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
    } else if (e.key === 'Tab') {
      // The browser moves on from the trigger, which has the focus again.
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const marked = filteredOptions.some((opt) => opt.value === activeValue);
      const next = optionFrom(
        filteredOptions,
        marked ? activeValue : value,
        e.key === 'ArrowDown' ? 1 : -1
      );
      setActiveValue(next);
      if (next !== undefined) {
        document
          .getElementById(selectOptionId(listboxId, next))
          ?.scrollIntoView?.({ block: 'nearest' });
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const only = filteredOptions.length === 1 ? filteredOptions[0]!.value : undefined;
      const chosen = filteredOptions.find((opt) => opt.value === activeValue)?.value ?? only;
      if (chosen !== undefined) handleSelect(chosen);
    }
    e.stopPropagation();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setIsOpen(!isOpen);
    } else if (e.key === 'Escape') {
      if (isOpen) setIsOpen(false);
      else onEscape?.();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && isOpen) {
      e.preventDefault();
      const next = optionFrom(options, value, e.key === 'ArrowDown' ? 1 : -1);
      if (next !== undefined) onChange?.(next);
    } else if (e.key === 'Tab' && isOpen) {
      close();
    }
  };

  const triggerState = disabled ? 'disabled' : isOpen ? 'open' : 'idle';

  return (
    <div className={`relative ${className}`} ref={containerRef} data-testid={dataTestId}>
      {label && (
        <span id={labelId} className="block text-xs font-medium mb-1 text-foreground-tertiary">
          {label}
        </span>
      )}
      <div
        ref={triggerRef}
        tabIndex={disabled ? -1 : 0}
        role="combobox"
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={
          isOpen && selectedOption ? selectOptionId(listboxId, selectedOption.value) : undefined
        }
        aria-disabled={disabled}
        onClick={() => {
          if (disabled) return;
          // A pointer press focuses the trigger, and a scripted `click()` does not. Without this a
          // field focused before stays focused under the open list, and its ring shows past the
          // list's edge.
          triggerRef.current?.focus();
          setIsOpen(!isOpen);
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          trigger({
            look: variant,
            size: selectSize,
            state: triggerState,
            ring: isOpen && !disableFocusRing
          }),
          triggerClassName
        )}
      >
        {/* `truncate` on the span, where it works; `title` recovers the text. */}
        <div className="flex items-center gap-2 min-w-0">
          {selectedOption?.color && (
            <div
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: selectedOption.color }}
            />
          )}
          {/* The trigger carries it too, or picking an option loses the mark that distinguished
              it in the list. */}
          {selectedOption?.icon && (
            <selectedOption.icon
              size={14}
              className="shrink-0 text-foreground-tertiary"
              aria-hidden
            />
          )}
          <span
            className={cn(
              'truncate',
              selectedOption ? 'text-foreground' : 'text-foreground-tertiary',
              selectedOption?.mono && 'font-mono'
            )}
            title={selectedOption ? selectedOption.label : placeholder}
          >
            {selectedOption ? selectedOption.label : placeholder}
          </span>
        </div>
        <MdExpandMore
          className={cn(
            'shrink-0 ml-2 transition-transform',
            isOpen ? 'text-primary rotate-180' : 'text-foreground-tertiary'
          )}
          size={selectSize === 'xs' ? 12 : 16}
        />
      </div>

      {isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            data-select-dropdown
            className="border rounded-md overflow-hidden bg-background-tertiary border-border"
            style={{
              position: 'fixed',
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`,
              minWidth: `${dropdownPosition.width}px`,
              width: 'auto',
              zIndex: dropdownPosition.zIndex
            }}
          >
            {searchable && (
              <div className="px-2 pt-2 pb-1">
                <input
                  autoComplete="off"
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setActiveValue(undefined);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  aria-label="Search options"
                  aria-controls={listboxId}
                  aria-activedescendant={
                    filteredOptions.some((opt) => opt.value === activeValue)
                      ? selectOptionId(listboxId, activeValue!)
                      : undefined
                  }
                  placeholder="Search..."
                  className="w-full h-7 px-2 text-xs rounded-md border outline-none bg-background-secondary border-[var(--color-border-control)] text-foreground focus:border-primary"
                />
              </div>
            )}
            <SelectOptions
              id={listboxId}
              options={filteredOptions}
              value={value}
              activeValue={searchable ? activeValue : undefined}
              aria-label={ariaLabel}
              aria-labelledby={labelledBy}
              emptyText={searchQuery ? 'No matches' : 'No options available'}
              onSelect={handleSelect}
              testId={dataTestId}
            />
          </div>,
          document.body
        )}
    </div>
  );
};
