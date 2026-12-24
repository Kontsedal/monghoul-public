import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdExpandMore as ExpandIcon, MdCheck, MdSearch } from 'react-icons/md';

export interface DropdownOption {
  value: string;
  label: string;
  color?: string;
}

// Colors reference the theme tokens bridged in main.css (`@theme inline`).
// Hover is emitted only in the rest state (not open, not disabled) via a compound variant.
//
// `h-6`, the `xs` height `Input`, `Select` and `Button` share, so the trigger's icon, label and
// caret sit on the same line as the toolbar buttons beside it.
//
// `text-10`, a tab toolbar's label size (`guides/tab-conventions.md`), so the query toolbar's
// Run, Explain and Builder and its dropdowns read in one size. The query toolbar is the one
// caller; the option rows in the open list keep `text-11`.
const triggerButton = cva(
  'flex items-center gap-1 h-6 px-1.5 text-10 rounded-md focus:outline-none transition-colors duration-150 min-w-0 max-w-48 w-full',
  {
    variants: {
      open: {
        true: 'text-foreground bg-hover',
        false: 'text-foreground-secondary'
      },
      disabled: {
        true: 'opacity-[0.35] cursor-not-allowed',
        false: 'cursor-pointer'
      }
    },
    compoundVariants: [
      { open: false, disabled: false, className: 'hover:bg-hover hover:text-foreground' }
    ],
    defaultVariants: { open: false, disabled: false }
  }
);

// The highlighted state (keyboard or hover — hover sets highlightedIndex) drives
// the row background, so no imperative style mutation is needed. A highlighted
// row's bg wins over a selected row's. The chosen row's label is `text-foreground` and its check
// mark carries the primary: primary as text on the selection ground is under 4.5:1 in five
// built-in themes. `themeContrast.client.test.ts` reads this recipe.
export const dropdownOptionRow = cva(
  'w-full flex items-center gap-2 px-2.5 py-1.5 text-11 text-left transition-colors duration-75 cursor-pointer',
  {
    variants: {
      selected: { true: 'text-foreground', false: '' },
      highlighted: { true: 'bg-hover', false: '' }
    },
    compoundVariants: [
      { selected: false, highlighted: false, className: 'text-foreground-secondary' },
      { selected: false, highlighted: true, className: 'text-foreground' },
      { selected: true, highlighted: false, className: 'bg-selection' }
    ],
    defaultVariants: { selected: false, highlighted: false }
  }
);

interface DropdownProps {
  options: DropdownOption[];
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Why the dropdown is disabled; its title says it, after the value. */
  disabledReason?: string | undefined;
  className?: string;
  label?: string;
  icon?: React.ReactNode;
  searchable?: boolean;
  'data-testid'?: string;
}

export const Dropdown: React.FC<DropdownProps> = ({
  options,
  value,
  onChange,
  placeholder = 'Select...',
  disabled = false,
  disabledReason,
  className = '',
  label,
  icon,
  searchable = false,
  'data-testid': dataTestId
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0, width: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // An open list takes Escape before the modal around it (`keybindings/escapeClaims.ts`). The
  // two `Escape` branches below stay for a dropdown rendered with no keybinding dispatcher.
  useEscapeClaim(isOpen, () => {
    setIsOpen(false);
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

  // Calculate dropdown position
  const updateDropdownPosition = useCallback(() => {
    if (!containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    const searchHeight = searchable ? 36 : 0;
    const estimatedHeight = Math.min(220, filteredOptions.length * 30 + 8 + searchHeight);

    // Calculate width — ensure dropdown is at least as wide as trigger
    const minWidth = 160;
    const maxWidth = 300;
    const width = Math.max(minWidth, Math.min(maxWidth, rect.width + 40));

    // Horizontal position
    let left = rect.left;
    if (left + width > viewportWidth - 8) {
      left = viewportWidth - width - 8;
    }
    if (left < 8) {
      left = 8;
    }

    // Vertical position
    const gap = 4;
    let top = rect.bottom + gap;
    if (spaceBelow < estimatedHeight && spaceAbove > spaceBelow) {
      top = rect.top - estimatedHeight - gap;
      if (top < 8) {
        top = 8;
      }
    } else {
      if (top + estimatedHeight > viewportHeight - 8) {
        top = viewportHeight - estimatedHeight - 8;
      }
    }

    setDropdownPosition({ top, left, width });
  }, [filteredOptions.length, searchable]);

  // Update position when dropdown opens
  useEffect(() => {
    if (!isOpen) return;

    const timeoutId = setTimeout(() => {
      updateDropdownPosition();
    }, 0);

    const handleScroll = () => updateDropdownPosition();
    const handleResize = () => updateDropdownPosition();

    /**
     * `capture: true` is load-bearing, not decoration. A scroll event does not bubble, but it does
     * traverse the CAPTURE phase — so one listener on `window` sees every scroll in the document,
     * including inside a scrollable panel the anchor sits in.
     *
     * It subsumes the obvious alternative: walking up every ancestor to `body`, calling
     * `getComputedStyle` on each and attaching the same handler to anything with a scrollable
     * `overflow`. That walk is also narrower than it looks — testing the `overflow` SHORTHAND
     * misses an `overflow-y: auto` container entirely.
     */
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);

    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [isOpen, updateDropdownPosition]);

  // Click outside handler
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

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  // Focus search input when dropdown opens
  useEffect(() => {
    if (isOpen && searchable) {
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
    if (!isOpen) {
      setSearchQuery('');
      setHighlightedIndex(-1);
    }
  }, [isOpen, searchable]);

  /**
   * Memoized so `handleKeyDown` below can list it in its deps. Left out, the keyboard path would
   * call the `onChange` this component saw on its FIRST render: Enter would run a stale handler
   * where a click runs the current one.
   */
  const handleSelect = useCallback(
    (optionValue: string) => {
      onChange?.(optionValue);
      setIsOpen(false);
    },
    [onChange]
  );

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        return;
      }

      if (!isOpen) {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
          e.preventDefault();
          setIsOpen(true);
        }
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev < filteredOptions.length - 1 ? prev + 1 : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : filteredOptions.length - 1));
      } else if (e.key === 'Enter' && highlightedIndex >= 0) {
        e.preventDefault();
        handleSelect(filteredOptions[highlightedIndex]!.value);
      }
    },
    [isOpen, highlightedIndex, filteredOptions, handleSelect]
  );

  return (
    // `handleKeyDown` sits on the trigger, not on this wrapper. The list is a portal, so the only
    // focusable descendant here is the button — and the search input inside the portal carries its
    // own complete handler. A handler on the wrapper could therefore never fire for anything the
    // button did not already receive.
    <div ref={containerRef} className={`relative ${className}`} data-testid={dataTestId}>
      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        className={triggerButton({ open: isOpen, disabled })}
      >
        {icon && <span className="shrink-0 text-foreground-tertiary">{icon}</span>}
        {selectedOption?.color && (
          <span className="connection-dot" style={{ backgroundColor: selectedOption.color }} />
        )}
        {label && (
          <span className="text-10 font-mono uppercase shrink-0 text-foreground-tertiary">
            {label}
          </span>
        )}
        {/*
          `title`, because this label is the thing that gives way. The query toolbar is
          `flex-nowrap` and its three dropdowns are what absorb a narrowing row, so `shop` becomes
          `s…` at a 344px strip, and `decisions/no-width-may-break-the-content.md` says truncation
          with no way back to the value is a dead end. `Select`'s trigger carries one for the same
          reason.
        */}
        <span
          className="flex-1 truncate text-left font-medium"
          title={
            disabled && disabledReason
              ? [selectedOption?.label, disabledReason].filter(Boolean).join('. ')
              : selectedOption?.label
          }
        >
          {selectedOption?.label || placeholder}
        </span>
        <ExpandIcon
          size={12}
          className={cn(
            'shrink-0 transition-transform duration-150 text-foreground-tertiary',
            isOpen && 'rotate-180'
          )}
        />
      </button>

      {isOpen &&
        !disabled &&
        createPortal(
          <div
            ref={dropdownRef}
            className="fixed border rounded-md bg-background-tertiary border-border min-w-40 max-w-[300px] z-dropdown"
            style={{
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`,
              width: `${dropdownPosition.width}px`
            }}
          >
            {searchable && (
              <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border">
                <MdSearch size={12} className="shrink-0 text-foreground-tertiary" />
                <input
                  autoComplete="off"
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setHighlightedIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsOpen(false);
                    } else if (e.key === 'Enter' && filteredOptions.length > 0) {
                      const idx = Math.max(highlightedIndex, 0);
                      handleSelect(filteredOptions[idx]!.value);
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setHighlightedIndex((prev) =>
                        prev < filteredOptions.length - 1 ? prev + 1 : 0
                      );
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setHighlightedIndex((prev) =>
                        prev > 0 ? prev - 1 : filteredOptions.length - 1
                      );
                    }
                    e.stopPropagation();
                  }}
                  placeholder="Filter..."
                  className="flex-1 bg-transparent text-11 outline-none text-foreground"
                />
              </div>
            )}
            <div className="max-h-48 overflow-y-auto overflow-x-hidden py-0.5">
              {filteredOptions.length === 0 ? (
                <div className="px-2.5 py-2 text-10 italic text-center text-foreground-tertiary">
                  {searchQuery ? 'No matches' : 'No options'}
                </div>
              ) : (
                filteredOptions.map((option, index) => {
                  const isSelected = option.value === value;
                  const isHighlighted = index === highlightedIndex;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => handleSelect(option.value)}
                      className={dropdownOptionRow({
                        selected: isSelected,
                        highlighted: isHighlighted
                      })}
                      onMouseEnter={() => setHighlightedIndex(index)}
                    >
                      {option.color && (
                        <span
                          className="connection-dot"
                          style={{ backgroundColor: option.color }}
                        />
                      )}
                      {/* A title, as the trigger has: connection, database and collection
                          names are the user's own and can be long. */}
                      <span className="truncate font-medium flex-1" title={option.label}>
                        {option.label}
                      </span>
                      {isSelected && <MdCheck size={12} className="shrink-0 text-primary" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
