import { type DateTextCodec, ISO_DATE_TEXT } from '@renderer/results/values/dateText';
import { getPlaceholder } from '@renderer/results/values/documentEdit';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdCalendarMonth } from 'react-icons/md';
import { DateCalendar, useDateCalendar } from './dateCalendar';

/*
 * The edit row has its own field surface, and every control in it uses it, the `Select`s included:
 * the row sits on `editingOverlayBackground`, its fields on `editingInputBackground` under an
 * `editingInputBorder` hairline, three section tokens each built-in theme tunes. The focused field
 * takes `editingInputFocus`, fitted (`focusColor` in `theme/palette.ts`) to 4.5:1 on the field and
 * the overlay; `themeContrast.client.test.ts` holds the floor. Classes rather than inline style, because
 * `:focus` cannot be inline.
 */
const EDIT_FIELD_SURFACE = 'bg-[var(--color-section-resultViewer-editingInputBackground)]';
const EDIT_FIELD_BORDER =
  'border-[var(--color-section-resultViewer-editingInputBorder)] focus:border-[var(--color-section-resultViewer-editingInputFocus)]';
const EDIT_FIELD_BORDER_ERROR = 'border-error focus:border-error';

/**
 * The date field of a cell edit, with the button that opens its calendar in a popover. The
 * calendar itself, its clock and its presets are in `dateCalendar.tsx`.
 */

export function DateInput({
  value,
  error,
  isSaving,
  inputClassName,
  codec = ISO_DATE_TEXT,
  autoFocus = true,
  onValueChange,
  onKeyDown
}: {
  value: string;
  error?: string;
  isSaving?: boolean;
  inputClassName?: string;
  /** Focus the field on mount; a field that shows beside the editor takes none. */
  autoFocus?: boolean;
  /**
   * How the field's text reads and writes: MongoDB's ISO text by default; a SQL cell
   * passes its column type's, so the text stays PostgreSQL's own (`sqlDateText.ts`).
   */
  codec?: DateTextCodec;
  onValueChange: (val: string) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
}) {
  const [open, setOpen] = useState(false);
  /**
   * Whether the text half has focus, lifted out of CSS because the BUTTON has to know.
   *
   * The two halves are one control: the input is `border-r-0` and the button closes the box. With
   * the focus colour on the input only, a focused field would draw it on three sides and the
   * un-focused colour on the fourth. `:focus-within` on a wrapper cannot express it either,
   * because the button is inside that wrapper and opening the calendar would then light the
   * border as if the user were typing.
   */
  const [inputFocused, setInputFocused] = useState(false);
  const calendar = useDateCalendar(value, codec, onValueChange);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // Outside click — portal-aware (ignores clicks on sibling portals like Select dropdowns)
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (buttonRef.current?.contains(target)) return;
      // Check if click landed in a sibling portal (e.g. Select dropdown)
      const bodyChildren = document.body.children;
      for (let i = 0; i < bodyChildren.length; i++) {
        const child = bodyChildren[i] as HTMLElement;
        if (child === popoverRef.current) continue;
        if (child.contains(target) && child.style.position === 'fixed') return;
      }
      setOpen(false);
    };
    const tid = setTimeout(() => document.addEventListener('mousedown', handler), 0);
    return () => {
      clearTimeout(tid);
      document.removeEventListener('mousedown', handler);
    };
  }, [open]);

  // Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [open]);

  const popoverWidth = 216;
  const getPopoverStyle = useCallback((): React.CSSProperties => {
    if (!buttonRef.current) return { left: 0, top: 0 };
    const rect = buttonRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    // Above only when it has more room than below; in a short window the calendar scrolls
    // inside its box, so no part of it is past the window's edge.
    const above = spaceBelow < 380 && rect.top > spaceBelow;
    const room = Math.max(120, (above ? rect.top : spaceBelow) - 12);
    return {
      // Inside the window: a field that a narrow strip scrolls can sit past its right edge
      // (a query parameter's field at 280 px).
      left: Math.max(8, Math.min(rect.right, window.innerWidth - 8) - popoverWidth),
      top: above ? rect.top - 6 : rect.bottom + 6,
      transform: above ? 'translateY(-100%)' : undefined,
      maxHeight: room,
      overflowY: 'auto'
    };
  }, []);

  return (
    <div className="relative min-w-0 flex-1 flex items-center gap-0">
      <input
        autoComplete="off"
        type="text"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => setInputFocused(true)}
        onBlur={() => setInputFocused(false)}
        placeholder={codec.placeholder ?? getPlaceholder('date')}
        // A codec's text is as long as its placeholder: a field that takes its width from its
        // content shows the whole text (a query parameter's field). The browser's
        // default of 20 characters cut `2026-10-01 00:00:00+00` at `+0`.
        {...(codec.placeholder ? { size: codec.placeholder.length + 1 } : {})}
        className={cn(
          'border border-r-0 font-mono min-w-0 w-full transition-colors outline-none',
          EDIT_FIELD_SURFACE,
          error ? EDIT_FIELD_BORDER_ERROR : EDIT_FIELD_BORDER,
          inputClassName || 'px-1.5 text-11 h-6'
        )}
        style={{ color: 'var(--color-foreground)', borderRadius: '6px 0 0 6px' }}
        disabled={isSaving}
        autoFocus={autoFocus}
        data-testid="edit-date-input"
      />
      <button
        ref={buttonRef}
        data-testid="edit-date-picker-btn"
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={isSaving}
        className={cn(
          'shrink-0 flex items-center justify-center border transition-colors',
          inputClassName?.includes('h-6') || !inputClassName ? 'h-6 w-6' : 'h-7 w-7',
          // An open picker keeps the primary colour; a closed one takes it on hover. `enabled:`
          // skips a disabled button, which already carries `disabled={isSaving}`.
          open ? 'text-primary' : 'text-foreground-tertiary enabled:hover:text-foreground'
        )}
        // Only `color` moves on hover, so the two section-scoped tokens stay inline — they are
        // not in `@theme inline` and nothing here changes them.
        style={{
          backgroundColor: 'var(--color-section-resultViewer-editingInputBackground)',
          // The input's own focus border, on the half of the box the input cannot reach.
          borderColor: error
            ? 'var(--color-error)'
            : inputFocused
              ? 'var(--color-section-resultViewer-editingInputFocus)'
              : 'var(--color-section-resultViewer-editingInputBorder)',
          borderRadius: '0 6px 6px 0',
          cursor: isSaving ? 'not-allowed' : 'pointer'
        }}
        title="Pick date"
        aria-label="Pick date"
      >
        <MdCalendarMonth size={14} />
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            // `--z-dropdown` clears the window-fullscreen result at `--z-fullscreen`,
            // which is portalled to body in resultViewer.view.tsx.
            className="animate-popover-in fixed z-dropdown rounded-lg border"
            style={{
              ...getPopoverStyle(),
              width: popoverWidth,
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)',
              backdropFilter: 'blur(12px)'
            }}
          >
            <DateCalendar calendar={calendar} />
          </div>,
          document.body
        )}
    </div>
  );
}
