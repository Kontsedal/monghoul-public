import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Input } from '@renderer/primitives/form/input';
import { useFormFieldLabelId } from '@renderer/primitives/layout/formSection/formFieldContext';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface AutocompleteOption {
  value: string;
  label: string;
  description?: string;
}

interface AutocompleteInputProps {
  /** Forwarded to the inner <input>, so a caller's <label htmlFor> can name it. */
  id?: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (value: string) => void;
  /**
   * The text the list filters by, when it is only a part of the field: the last column of a key
   * such as `id, t`. The field's whole value is the default. The caller then writes the pick into
   * the right place in `onSelect`.
   */
  query?: string;
  options: AutocompleteOption[];
  placeholder?: string;
  wrapperClassName?: string;
  disabled?: boolean;
  maxResults?: number;
  /** Offer every option when the input is focused and empty, rather than nothing. */
  showAllOnFocus?: boolean;
  /** The field's state: a problem draws the error edge (`Input`'s `invalid`). */
  invalid?: boolean;
  /** The accessible name of a field with no visible label, such as a grid cell. */
  ariaLabel?: string;
  /** The field's height and text, as `Input`'s. */
  inputSize?: 'xs' | 'sm' | 'md';
  /**
   * A key the caller handles after the list's own keys, such as Enter moving to the next row of a
   * grid in the SQL column editor. An arrow key that moves the active option, and an Enter
   * that picks one, do not get here.
   */
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  'data-testid'?: string;
}

/** True for a key press with Ctrl, Cmd or Alt held: a shortcut, which the list leaves alone. */
const hasShortcutModifier = (event: React.KeyboardEvent) =>
  event.ctrlKey || event.metaKey || event.altKey;

export const AutocompleteInput: React.FC<AutocompleteInputProps> = ({
  id,
  value,
  onChange,
  onSelect,
  query,
  options,
  placeholder,
  wrapperClassName,
  disabled,
  maxResults = 10,
  showAllOnFocus = false,
  invalid,
  ariaLabel,
  inputSize,
  onKeyDown,
  'data-testid': dataTestId
}) => {
  const [showDropdown, setShowDropdown] = useState(false);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0, width: 0 });
  /**
   * The value of the active option: the one the arrow keys or the pointer is on. `null` until the
   * user presses an arrow or moves the pointer over the list. Enter picks it only when the keys
   * moved there (`keyed`), so Enter after typing keeps the typed text.
   */
  const [activeValue, setActiveValue] = useState<string | null>(null);
  /** The keys moved the active option. Only then does it get the focus ring, and scroll. */
  const [keyed, setKeyed] = useState(false);
  /** The name of the field's own `<label>`, which the list takes as its name too. */
  const [labelText, setLabelText] = useState<string | undefined>(undefined);
  const inputWrapperRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const listId = useId();
  const optionDomId = (optionValue: string) => `${listId}-${encodeURIComponent(optionValue)}`;

  /** Open or close the list. A close also clears the active option. */
  const setOpen = useCallback((open: boolean) => {
    setShowDropdown(open);
    if (!open) {
      setActiveValue(null);
      setKeyed(false);
    }
  }, []);

  const filterText = query ?? value;

  const filteredOptions = useMemo(() => {
    if (filterText.length === 0) {
      return showAllOnFocus ? options.slice(0, maxResults) : [];
    }
    return options
      .filter((option) => option.label.toLowerCase().includes(filterText.toLowerCase()))
      .sort((a, b) => {
        // Sort by shortest match first
        const aLen = a.label.length;
        const bLen = b.label.length;
        if (aLen !== bLen) {
          return aLen - bLen;
        }
        // If same length, sort by exact match first, then alphabetically
        const lowerValue = filterText.toLowerCase();
        const aExact = a.label.toLowerCase() === lowerValue;
        const bExact = b.label.toLowerCase() === lowerValue;
        if (aExact !== bExact) {
          return aExact ? -1 : 1;
        }
        return a.label.localeCompare(b.label);
      })
      .slice(0, maxResults);
  }, [filterText, options, maxResults, showAllOnFocus]);

  /**
   * Whether focusing adds anything, or the field already holds the answer. A pre-filled form
   * (Create Index from "duplicate this index") must not open a list naming only its own value: an
   * exact match is a choice, a partial one (`mon` for `MongoDB`) a query. The list is filtered by
   * the value, so a `showAllOnFocus` picker that arrives filled would show one row anyway; to pick
   * again, clear the field.
   */
  const hasSuggestionsBeyondValue = useMemo(
    () => filteredOptions.some((option) => option.label.toLowerCase() !== filterText.toLowerCase()),
    [filteredOptions, filterText]
  );

  const updateDropdownPosition = useCallback(() => {
    if (!inputWrapperRef.current) return;
    const rect = inputWrapperRef.current.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;

    /**
     * Measure the panel at the width it will have. On first open `dropdownPosition` starts at width
     * 0, so every option wraps and `offsetHeight` reads the 256px cap; the position would be
     * computed for that and never redone, leaving a short list far above its field. Setting the
     * width first costs one reflow. The estimate covers a panel not yet in the DOM.
     */
    if (dropdownRef.current) dropdownRef.current.style.width = `${rect.width}px`;
    const actualHeight = dropdownRef.current?.offsetHeight;
    const estimatedHeight = Math.min(256, filteredOptions.length * 40 + 8);
    const dropdownHeight = actualHeight || estimatedHeight;

    const shouldPositionUp = spaceBelow < dropdownHeight && spaceAbove > spaceBelow;

    // Horizontal position (ensure it doesn't overflow viewport)
    let left = rect.left;
    if (left + rect.width > viewportWidth - 8) left = viewportWidth - rect.width - 8;
    if (left < 8) left = 8;

    const gap = 4;
    let top: number;
    if (shouldPositionUp) {
      top = rect.top - dropdownHeight - gap;
      if (top < 8) top = 8;
    } else {
      top = rect.bottom + gap;
      if (top + dropdownHeight > viewportHeight - 8) top = viewportHeight - dropdownHeight - 8;
    }

    setDropdownPosition({ top, left, width: rect.width });
  }, [filteredOptions]);

  /**
   * Position the panel before the browser paints it. React has committed the portal by the time a
   * layout effect runs, and the state it sets is flushed before paint. A `useEffect` or a timeout
   * would let the panel paint once at the position the last open left, `{top: 0, left: 0}` on a
   * first open.
   */
  useLayoutEffect(() => {
    if (showDropdown && filteredOptions.length > 0) {
      updateDropdownPosition();

      const handleScroll = () => {
        updateDropdownPosition();
      };

      const handleResize = () => {
        updateDropdownPosition();
      };

      /**
       * `capture: true` is load-bearing, not decoration. A scroll event does not bubble, but it
       * does traverse the CAPTURE phase — so one listener on `window` sees every scroll in the
       * document, including inside a scrollable panel the field sits in.
       *
       * It subsumes the obvious alternative: walking up every ancestor to `body`, calling
       * `getComputedStyle` on each and attaching the same handler to anything with a scrollable
       * `overflow`. That walk is also narrower than it looks — testing the `overflow` SHORTHAND
       * misses an `overflow-y: auto` container entirely.
       */
      window.addEventListener('scroll', handleScroll, true);
      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('scroll', handleScroll, true);
        window.removeEventListener('resize', handleResize);
      };
    }
    return undefined;
  }, [showDropdown, filteredOptions.length, updateDropdownPosition]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        inputWrapperRef.current &&
        !inputWrapperRef.current.contains(event.target as Node) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    if (showDropdown) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
    return undefined;
  }, [showDropdown, setOpen]);

  const shouldShowDropdown = showDropdown && filteredOptions.length > 0 && !disabled;
  const activeIndex = shouldShowDropdown
    ? filteredOptions.findIndex((option) => option.value === activeValue)
    : -1;
  const activeOption = activeIndex >= 0 ? filteredOptions[activeIndex] : undefined;
  // Only an option the keys moved to is the one Enter picks and a screen reader hears. An option
  // under the pointer is highlighted and no more: a list can open under a still pointer, and Enter
  // must then keep the text the user typed.
  const keyedOption = keyed ? activeOption : undefined;
  const activeId = keyedOption ? optionDomId(keyedOption.value) : undefined;

  // The option the keys moved to stays in view. A pointer move does not scroll: the option under
  // the pointer is in view already.
  useEffect(() => {
    if (!keyed || !activeId) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId, keyed]);

  // The list has the name of its field: the caller's `ariaLabel`, or the `<label>` that names
  // the field through `id`, or else the label of the `FormField` around the field, which names
  // the field too (`Input`). The `<label>` is read when the list opens, because it is the caller's.
  const formFieldLabelId = useFormFieldLabelId();
  useLayoutEffect(() => {
    if (!shouldShowDropdown || ariaLabel) return;
    const label = inputWrapperRef.current?.querySelector('input')?.labels?.[0];
    setLabelText(label?.textContent?.trim() || undefined);
  }, [shouldShowDropdown, ariaLabel]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = e.target.value;
    onChange(newValue);
    // A new text is a new list: nothing in it is active until an arrow key moves there.
    setActiveValue(null);
    setKeyed(false);
    setShowDropdown(newValue.length > 0 || showAllOnFocus);
  };

  const handleOptionClick = (option: AutocompleteOption) => {
    onSelect(option.value);
    setOpen(false);
  };

  /** Move the active option by `step`, with wrap. A shut list opens on the first or last one. */
  const moveActive = (step: 1 | -1) => {
    const count = filteredOptions.length;
    const next =
      activeIndex < 0 ? (step === 1 ? 0 : count - 1) : (activeIndex + step + count) % count;
    setActiveValue(filteredOptions[next]?.value ?? null);
    setKeyed(true);
    setShowDropdown(true);
  };

  /**
   * The field keeps the focus, and the keys drive the list through `aria-activedescendant`: the
   * WAI-ARIA combobox with a listbox popup, list autocomplete and manual selection. Home and End
   * stay with the text caret.
   */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (disabled || filteredOptions.length === 0 || hasShortcutModifier(e)) break;
        e.preventDefault();
        moveActive(e.key === 'ArrowDown' ? 1 : -1);
        return;
      case 'Enter':
        // Enter on the option the keys moved to picks it, as a click does. It stops there, so a form around
        // the field does not submit and the caller's Enter (the next row of a grid) does not run.
        if (keyedOption && !hasShortcutModifier(e) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          handleOptionClick(keyedOption);
          return;
        }
        // With no active option, Enter leaves the field: the list closes, and the caller moves
        // the focus.
        setOpen(false);
        break;
      // Tab leaves the field and picks nothing, as Escape does.
      case 'Escape':
      case 'Tab':
        setOpen(false);
        break;
      default:
        break;
    }
    onKeyDown?.(e);
  };

  /**
   * A pointer move over an option makes it the active one, so the pointer and the keys share one
   * highlight. A move with no change of position is skipped: Chromium sends one when the list
   * scrolls under a still pointer, and it must not take the active option from the keys.
   */
  const handleOptionPointerMove = (event: React.MouseEvent, option: AutocompleteOption) => {
    const last = lastPointerRef.current;
    if (last && last.x === event.clientX && last.y === event.clientY) return;
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    setActiveValue(option.value);
    setKeyed(false);
  };

  // An open list takes Escape before the modal around it, so dismissing a suggestion does not
  // close the form (`keybindings/escapeClaims.ts`). `handleKeyDown` stays for a field rendered
  // with no keybinding dispatcher. A shut list makes no claim, so Escape reaches the modal.
  useEscapeClaim(shouldShowDropdown, () => {
    setOpen(false);
    return true;
  });

  return (
    <>
      <div ref={inputWrapperRef} className={wrapperClassName}>
        <Input
          id={id}
          value={value}
          onChange={handleInputChange}
          onFocus={() => setOpen(hasSuggestionsBeyondValue)}
          // The list closes when the focus leaves for a field that is not in it, such as Tab to
          // the next cell of a grid, where an open list covers the row under it.
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (!next || !dropdownRef.current?.contains(next)) setOpen(false);
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={shouldShowDropdown}
          aria-controls={shouldShowDropdown ? listId : undefined}
          aria-activedescendant={activeId}
          wrapperClassName="w-full"
          {...(invalid ? { invalid: true } : {})}
          {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
          {...(inputSize ? { inputSize } : {})}
          data-testid={dataTestId}
        />
      </div>
      {shouldShowDropdown &&
        createPortal(
          // biome-ignore lint/a11y/noStaticElementInteractions: a pointer-only convenience over a keyboard-complete field (pitfalls/biome-a11y-rules-and-their-blind-spots.md): the handler only keeps the field's focus, and the keyboard never leaves the field.
          // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the same handler, the same reason.
          <div
            ref={dropdownRef}
            data-testid="autocomplete-dropdown"
            // The field keeps the focus on a mousedown anywhere in the list, its scrollbar too, so
            // its blur does not close the list under the click. WebKit does not focus a clicked
            // button, so the rule holds on every platform.
            onMouseDown={(event) => event.preventDefault()}
            className="fixed border rounded max-h-64 overflow-y-auto bg-background-tertiary border-border z-dropdown"
            style={{
              top: `${dropdownPosition.top}px`,
              left: `${dropdownPosition.left}px`,
              width: `${dropdownPosition.width}px`
            }}
          >
            <div
              id={listId}
              role="listbox"
              aria-label={ariaLabel ?? labelText}
              aria-labelledby={
                ariaLabel === undefined && labelText === undefined ? formFieldLabelId : undefined
              }
              data-testid="autocomplete-listbox"
            >
              {filteredOptions.map((option) => (
                <button
                  key={option.value}
                  id={optionDomId(option.value)}
                  type="button"
                  role="option"
                  aria-selected={option === activeOption}
                  // The field keeps the focus and Tab goes on to the next field, so an option is
                  // never a stop in the Tab order.
                  tabIndex={-1}
                  // The option's own words cannot address it: the label sits in a child span
                  // beside a description ("Number | 4 unique"), so the button's text is both and
                  // matches neither. `option.value` is the field path, which is what a caller
                  // knows.
                  data-testid={`autocomplete-option-${option.value}`}
                  onClick={() => handleOptionClick(option)}
                  onMouseMove={(event) => handleOptionPointerMove(event, option)}
                  // One highlight for the pointer and the keys: the hover ground, on the active
                  // option only. The keys add the primary ring, as in the tab switcher, because the
                  // hover ground alone is close to the list's own ground in every built-in theme.
                  className={cn(
                    'w-full text-left px-3 py-2 transition-colors text-sm focus:outline-none text-foreground aria-selected:bg-hover',
                    keyed &&
                      option === activeOption &&
                      'shadow-[inset_0_0_0_2px_var(--color-primary)]'
                  )}
                >
                  <span>{option.label}</span>
                  {option.description && (
                    <span className="text-xs ml-2 text-foreground-tertiary">
                      • {option.description}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
