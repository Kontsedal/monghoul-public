/**
 * The editor in a result cell, for every engine: one text field that fills the
 * cell frame. The anchored editor's layer draws it over the cell, with the type choice on the
 * layer's toolbar. The engine's adapter says what the keys do (the SQL grid stages, MongoDB
 * writes), so this view knows no engine.
 *
 * - **Keys.** Enter commits, Escape cancels, Alt+Enter grows the field into a text box with the
 *   caret's place. The owner's `onKey` sees each key first, for Tab and Shift+Tab. The other keys (the
 *   arrows, Home, End, Ctrl+A, Ctrl+C, Ctrl+V) are the field's own: the grid ignores a key whose
 *   target is a field (`useGridKeyboard`).
 * - **The mouse.** The field stops `mousedown`, `click`, `dblclick` and `contextmenu`, so a
 *   double-click on a word does not open the cell's edit again and reset the text, and a
 *   right-click shows the field's own menu with Paste.
 * - **The focus.** The field takes the focus when it mounts only if the focus is on nothing or in
 *   its grid, so a row that scrolls back into view never takes the focus from another control.
 *   A blur while the window keeps the focus goes to the owner's `onBlur` (SQL stages); a
 *   switch to another window is no blur of the edit.
 */
import type React from 'react';
import { useLayoutEffect, useRef } from 'react';

/** Where the caret goes: all the text selected, the end, or a place in the text. */
export type InCellCaret = 'select' | 'end' | number;

/** Puts the caret of a text field: all the text selected, the end, or a place. */
export function placeCaret(field: HTMLInputElement | HTMLTextAreaElement, caret: InCellCaret) {
  if (caret === 'select') {
    field.select();
    return;
  }
  const at = caret === 'end' ? field.value.length : Math.min(caret, field.value.length);
  field.setSelectionRange(at, at);
}

/** Whether a field may take the focus as it mounts: the focus is on nothing, or in its grid. */
export function focusIsFree(field: HTMLElement): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  return field.closest('[data-kb-context="table"]')?.contains(active) ?? false;
}

export interface InCellEditorProps {
  value: string;
  /** Shown while the field is empty: a SQL cell's `NULL` or `DEFAULT`. */
  placeholder?: string | undefined;
  /** The field's name for a screen reader: `Edit <column> · <type>`. */
  ariaLabel: string;
  invalid?: boolean;
  /** The line a screen reader hears with the field: the anchored editor's keys. */
  describedBy?: string | undefined;
  /** The refusal the field points to while `invalid`. */
  errorId?: string | undefined;
  /** A number column's field aligns its text to the right, as its cells do. */
  align?: 'left' | 'right';
  /** Where the caret goes when the field mounts. */
  caret: InCellCaret;
  /** A new text, and the caret's place after it. */
  onChange: (value: string, caret?: number) => void;
  /** Keys the owner handles first, such as Tab; return true to stop there. */
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => boolean;
  /** Enter. */
  onCommit: () => void;
  /** Escape. */
  onCancel: () => void;
  /** Alt+Enter, or a paste of several lines: grow into a text box, with the caret's place. */
  onGrow: (caret: number) => void;
  /** The focus went to another place in the window, such as a click on another cell. */
  onBlur?: () => void;
  /** The text stays as it is, as while MongoDB's write runs; the keys still work. */
  readOnly?: boolean;
}

export function InCellEditor({
  value,
  placeholder,
  ariaLabel,
  invalid = false,
  describedBy,
  errorId,
  align = 'left',
  caret,
  onChange,
  onKey,
  onCommit,
  onCancel,
  onGrow,
  onBlur,
  readOnly = false
}: InCellEditorProps): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null);
  // The caret of the mount: a later prop is no new opening of the field.
  const caretAtMount = useRef(caret);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field || !focusIsFree(field)) return;
    field.focus({ preventScroll: true });
    placeCaret(field, caretAtMount.current);
  }, []);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <input
      ref={ref}
      type="text"
      data-testid="edit-value"
      className="tv-cell__input"
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      aria-errormessage={invalid ? errorId : undefined}
      value={value}
      placeholder={placeholder}
      spellCheck={false}
      autoComplete="off"
      readOnly={readOnly}
      style={align === 'right' ? { textAlign: 'right' } : undefined}
      onChange={(e) => onChange(e.target.value, e.target.selectionStart ?? undefined)}
      onPaste={(e) => {
        // A text field drops line breaks, so a pasted text with one grows into the text box.
        const pasted = e.clipboardData.getData('text');
        if (readOnly || !/[\r\n]/.test(pasted)) return;
        e.preventDefault();
        const from = e.currentTarget.selectionStart ?? value.length;
        const to = e.currentTarget.selectionEnd ?? from;
        onChange(value.slice(0, from) + pasted + value.slice(to), from + pasted.length);
        onGrow(from + pasted.length);
      }}
      onKeyDown={(e) => {
        // A key that composes a character (IME) is the field's. WebKit ends the composition
        // before the Enter that confirms it, and gives that Enter keyCode 229.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (onKey?.(e)) return;
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          else if (e.altKey) onGrow(e.currentTarget.selectionStart ?? value.length);
          else onCommit();
        }
      }}
      onBlur={() => {
        if (document.hasFocus()) onBlur?.();
      }}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
    />
  );
}
