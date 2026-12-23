/**
 * The fields of the anchored editor's layer.
 * - The frame is the cell's own box (`tv-cell`) with the edit outline, on an opaque ground so the
 *   cell's text does not show through.
 * - The text box grows from the cell's corner: at least 320 px and 4 rows, up to 10, resizable in
 *   height only, monospace for JSON. Enter adds a line, Ctrl or Cmd with Enter commits, Escape
 *   cancels, Tab reaches the toolbar. It takes free focus on mount, with the opening caret.
 * - The boolean is a `SegmentedGroup`, so both values stay in view.
 */
import '@renderer/results/views/tableView/tableView.css';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { focusIsFree, type InCellCaret, placeCaret } from '../inCellEditor';

/** The edit's frame colour: the section's focus token, or the error colour under a refusal. */
const frameColour = (invalid: boolean): string =>
  invalid ? 'var(--color-error)' : 'var(--color-section-resultViewer-editingInputFocus)';

/** The edit's ground: the cell's 12% wash of the focus token, made opaque on the background. */
const EDIT_GROUND =
  'color-mix(in srgb, var(--color-section-resultViewer-editingInputFocus) 12%, var(--color-background))';

export function CellFrame({
  small = false,
  numeric = false,
  mono = false,
  invalid = false,
  children
}: {
  /** The compact grid: `tv-cell--small`. */
  small?: boolean;
  /** A number column: the field aligns right, as the column's cells do. */
  numeric?: boolean;
  /** A date or a JSON column: the cell's monospace face, as `providerCell.tsx` draws it. */
  mono?: boolean;
  invalid?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      data-testid="edit-cell-frame"
      className={cn(
        'tv-cell tv-cell--editing h-full',
        small && 'tv-cell--small',
        numeric && 'tv-cell--numeric',
        mono && 'font-mono'
      )}
      style={{
        width: '100%',
        backgroundColor: EDIT_GROUND,
        outlineColor: frameColour(invalid),
        // The size goes inline: `.tv-cell` sets one, and a class would tie with it.
        ...(mono ? { fontSize: 'var(--text-xs)' } : {})
      }}
    >
      {children}
    </div>
  );
}

/** The text box's line height, in px: one line of the cell's type with its leading. */
const LINE_PX = 18;
const MIN_ROWS = 4;
const MAX_ROWS = 10;
/** 4px of padding above and below the lines. */
const BOX_PADDING_PX = 8;

export function TextBoxField({
  value,
  ariaLabel,
  describedBy,
  errorId,
  invalid = false,
  mono = false,
  placeholder,
  caret,
  readOnly = false,
  onChange,
  onCommit,
  onCancel
}: {
  value: string;
  ariaLabel: string;
  describedBy?: string | undefined;
  errorId?: string | undefined;
  invalid?: boolean;
  /** A JSON text: monospace. */
  mono?: boolean;
  /** Shown while the box is empty: a SQL cell's `NULL` or `DEFAULT`. */
  placeholder?: string | undefined;
  /** Where the caret goes when the box mounts; no focus is taken without one. */
  caret?: InCellCaret;
  /** The text stays as it is, as while MongoDB's write runs; the keys still work. */
  readOnly?: boolean;
  onChange: (value: string) => void;
  /** Ctrl or Cmd with Enter. */
  onCommit?: () => void;
  /** Escape. */
  onCancel?: () => void;
}): React.JSX.Element {
  const lines = value.split('\n').length;
  const ref = useRef<HTMLTextAreaElement>(null);
  // The caret of the mount: a later prop is no new opening of the box.
  const caretAtMount = useRef(caret);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || caretAtMount.current === undefined || !focusIsFree(box)) return;
    box.focus({ preventScroll: true });
    placeCaret(box, caretAtMount.current);
  }, []);
  return (
    <textarea
      autoComplete="off"
      ref={ref}
      data-testid="edit-value"
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      aria-errormessage={invalid ? errorId : undefined}
      value={value}
      placeholder={placeholder}
      rows={Math.min(MAX_ROWS, Math.max(MIN_ROWS, lines))}
      spellCheck={false}
      readOnly={readOnly}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // A key that composes a character (IME) is the box's.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        const commit = e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onCommit;
        const cancel = e.key === 'Escape' && onCancel;
        if (!commit && !cancel) return;
        e.preventDefault();
        e.stopPropagation();
        if (commit) onCommit();
        else if (cancel) onCancel();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={cn(
        'block w-full resize-y border-0 px-2 py-1 text-foreground',
        mono ? 'font-mono text-11' : 'text-12'
      )}
      style={{
        lineHeight: `${LINE_PX}px`,
        maxHeight: MAX_ROWS * LINE_PX + BOX_PADDING_PX,
        backgroundColor: EDIT_GROUND,
        outline: `2px solid ${frameColour(invalid)}`,
        outlineOffset: -2
      }}
    />
  );
}

const BOOLEAN_OPTIONS = [
  { key: 'true', label: 'true' },
  { key: 'false', label: 'false' }
] as const;

/** The least width of the true and false group: a narrower cell lets the layer grow. */
const BOOLEAN_MIN_WIDTH = 90;
/**
 * The most width the group takes. A tree's value cell is as wide as the window, and a group as
 * wide as that would put true and false a screen apart.
 */
const BOOLEAN_MAX_WIDTH = 140;

/** The group's width over a cell of this width: the cell's, from 90 px up to 140 px. */
export const booleanFieldWidth = (cellWidth: number): number =>
  Math.min(Math.max(cellWidth, BOOLEAN_MIN_WIDTH), BOOLEAN_MAX_WIDTH);

/**
 * The group is the field, so it takes no edit outline: its own border is the frame, and a second
 * one 1 px outside it reads as a doubled edge. Its width is `booleanFieldWidth` of the cell's.
 */
export function BooleanField({
  value,
  ariaLabel,
  autoFocus = false,
  onChange
}: {
  /** Null: neither is chosen, as for a SQL NULL or DEFAULT; a pick makes it a value. */
  value: boolean | null;
  ariaLabel: string;
  /** Take the focus as it mounts, when the focus is free: the chosen radio, or `true`. */
  autoFocus?: boolean;
  onChange: (value: boolean) => void;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const focusAtMount = useRef(autoFocus);
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame || !focusAtMount.current || !focusIsFree(frame)) return;
    const radio =
      frame.querySelector<HTMLInputElement>('input[type="radio"]:checked') ??
      frame.querySelector<HTMLInputElement>('input[type="radio"]');
    radio?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={ref}
      data-testid="edit-cell-frame"
      className="flex h-full items-center px-px"
      style={{ backgroundColor: EDIT_GROUND }}
    >
      <SegmentedGroup<'true' | 'false' | ''>
        options={BOOLEAN_OPTIONS}
        value={value === null ? '' : value ? 'true' : 'false'}
        onChange={(key) => onChange(key === 'true')}
        size="xs"
        fill
        ariaLabel={ariaLabel}
        testIdPrefix="edit-boolean"
      />
    </div>
  );
}
