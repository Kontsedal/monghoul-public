import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import type { EditableType } from '@renderer/results/values/documentEdit';
import { formatValueForInput, getPlaceholder } from '@renderer/results/values/documentEdit';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
 * The kinds the type choice can hold: MongoDB's types, a SQL column's DEFAULT keyword, which has
 * no value to type, and the JSON text of a node of a SQL JSON value, typed as text.
 */
export type EditInputType = EditableType | 'default' | 'json';

/** One entry of the type choice. */
export interface EditTypeOption {
  value: EditInputType;
  label: string;
}

/** MongoDB's type choice: the default of `typeOptions`. */
export const MONGO_TYPE_OPTIONS: EditTypeOption[] = [
  { value: 'string', label: 'String' },
  { value: 'int32', label: 'Int32' },
  { value: 'long', label: 'Long' },
  { value: 'double', label: 'Double' },
  { value: 'decimal128', label: 'Decimal128' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'date', label: 'Date' },
  { value: 'objectId', label: 'ObjectId' },
  { value: 'null', label: 'Null' }
];

interface EditInputsProps {
  currentType: EditInputType;
  value: unknown;
  error?: string;
  isSmall?: boolean;
  isSaving?: boolean;
  enumValues?: string[];
  /** The type choice; absent: MongoDB's types. A SQL cell offers its value, NULL and DEFAULT. */
  typeOptions?: EditTypeOption[];
  /** Focus the value field on mount; a form of several fields focuses one only. */
  autoFocus?: boolean;
  /** The date field's text: absent, MongoDB's ISO text; a SQL cell passes its type's. */
  dateCodec?: DateTextCodec;
  onTypeChange: (type: EditInputType) => void;
  onValueChange: (value: unknown) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  /** A text with line breaks: the value is a text area of several lines. */
  multiline?: boolean;
  /**
   * A boolean is true and false in one segmented row, as the grid editor's (`BooleanField`), not
   * a list: a query parameter's field.
   */
  booleanGroup?: boolean;
}

/** A `Select` hovers where an input does not; keep the hover on the hairline it started on. */
const EDIT_SELECT_SURFACE = `${EDIT_FIELD_SURFACE} border-[var(--color-section-resultViewer-editingInputBorder)] hover:border-[var(--color-section-resultViewer-editingInputBorder)]`;

import type { DateTextCodec } from '@renderer/results/values/dateText';
import { DateInput } from './dateTimeInputs';

/**
 * Combobox: text input with dropdown suggestions from schema enum values.
 * Always allows custom values — suggestions are hints, not constraints.
 */
function EnumCombobox({
  value,
  enumValues,
  error,
  isSaving,
  inputClassName,
  autoFocus = true,
  onValueChange,
  onKeyDown
}: {
  value: string;
  enumValues: string[];
  error?: string;
  isSaving?: boolean;
  inputClassName?: string;
  /** Focus the field on mount; a field that shows beside the editor takes none. */
  autoFocus?: boolean;
  onValueChange: (val: string) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
}) {
  const [open, setOpen] = useState(false);
  /**
   * Whether the user typed since the list opened. Every label shows until then, as the anchored
   * editor's list does (`useEnumDrop`): a field that holds `paid` still offers the other labels.
   */
  const [typed, setTyped] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Filter suggestions by current input
  const filtered = useMemo(() => {
    if (!value || !typed) return enumValues;
    const lower = value.toLowerCase();
    return enumValues.filter((v) => v.toLowerCase().includes(lower));
  }, [value, enumValues, typed]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Scroll highlighted item into view
  useEffect(() => {
    if (highlightIndex >= 0 && listRef.current) {
      const item = listRef.current.children[highlightIndex] as HTMLElement;
      item?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightIndex]);

  const selectItem = useCallback(
    (item: string) => {
      onValueChange(item);
      setOpen(false);
      setHighlightIndex(-1);
    },
    [onValueChange]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && filtered.length > 0) {
        e.preventDefault();
        setOpen(true);
        setHighlightIndex(0);
        return;
      }

      if (open) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setHighlightIndex((i) => (i < filtered.length - 1 ? i + 1 : 0));
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setHighlightIndex((i) => (i > 0 ? i - 1 : filtered.length - 1));
          return;
        }
        if (e.key === 'Enter' && highlightIndex >= 0 && filtered[highlightIndex]) {
          e.preventDefault();
          selectItem(filtered[highlightIndex]);
          return;
        }
        if (e.key === 'Escape') {
          setOpen(false);
          setHighlightIndex(-1);
          // Don't propagate — let the next Escape close the editor
          return;
        }
      }

      onKeyDown?.(e);
    },
    [open, highlightIndex, filtered, selectItem, onKeyDown]
  );

  return (
    <div ref={wrapperRef} className="relative min-w-0 flex-1">
      <input
        autoComplete="off"
        type="text"
        // Shares `edit-value` with the plain text input on purpose: to a caller they are the same
        // slot — the value half of the editor — and which one renders depends on whether the
        // schema analysis found enum values for the field. A caller should not have to know that.
        data-testid="edit-value"
        value={value}
        onChange={(e) => {
          onValueChange(e.target.value);
          setOpen(true);
          setTyped(true);
          setHighlightIndex(-1);
        }}
        onFocus={() => {
          setOpen(true);
          setTyped(false);
        }}
        onKeyDown={handleKeyDown}
        placeholder={getPlaceholder('string')}
        className={cn(
          'border font-mono min-w-0 w-full transition-colors rounded-md outline-none',
          EDIT_FIELD_SURFACE,
          error ? EDIT_FIELD_BORDER_ERROR : EDIT_FIELD_BORDER,
          inputClassName || 'px-1.5 text-11 h-6'
        )}
        style={{ color: 'var(--color-foreground)' }}
        title={error}
        aria-invalid={error ? true : undefined}
        disabled={isSaving}
        autoFocus={autoFocus}
      />

      {open && filtered.length > 0 && (
        <EnumOptionList
          listRef={listRef}
          items={filtered}
          value={value}
          highlightIndex={highlightIndex}
          className="absolute left-0 right-0 top-full mt-0.5 z-30"
          onPick={selectItem}
          onHighlight={setHighlightIndex}
        />
      )}
    </div>
  );
}

/**
 * The list of enum labels under an enum field. `EnumCombobox` places it under its input; the
 * anchored editor places it in its layer, under the cell.
 */
export function EnumOptionList({
  listRef,
  items,
  value,
  highlightIndex,
  className,
  embedded = false,
  onPick,
  onHighlight
}: {
  listRef?: React.Ref<HTMLDivElement>;
  items: readonly string[];
  /** The field's text: the label equal to it takes the primary colour, as the chosen one. */
  value: string;
  highlightIndex: number;
  /** Where the list sits: its owner's placement classes. */
  className?: string;
  /**
   * The list sits inside a surface that has its own edge and fill, as the anchored editor's
   * layer: no second border, corner or fill inside it.
   */
  embedded?: boolean;
  onPick: (item: string) => void;
  onHighlight: (index: number) => void;
}): React.JSX.Element {
  return (
    // A div rather than a <ul>: `noNoninteractiveElementToInteractiveRole` (gated at error)
    // rejects `role="listbox"` on a list element, and `primitives/form/select` already builds
    // its listbox out of divs for the same reason.
    <div
      ref={listRef}
      role="listbox"
      aria-label="Suggestions"
      className={cn(!embedded && 'border', 'overflow-auto', className)}
      style={
        embedded
          ? { maxHeight: '160px' }
          : {
              backgroundColor: 'var(--color-section-resultViewer-editingInputBackground)',
              borderColor: 'var(--color-border)',
              maxHeight: '160px',
              borderRadius: 6
            }
      }
    >
      {items.map((item, i) => (
        <div
          key={item}
          role="option"
          tabIndex={-1}
          aria-selected={i === highlightIndex}
          data-testid={`edit-enum-option-${item}`}
          className="px-2 py-1 text-10 font-mono cursor-pointer truncate"
          style={{
            backgroundColor: i === highlightIndex ? 'var(--color-hover)' : 'transparent',
            color: item === value ? 'var(--color-primary)' : 'var(--color-foreground)'
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(item);
          }}
          onMouseEnter={() => onHighlight(i)}
        >
          {item}
        </div>
      ))}
    </div>
  );
}

export const EditInputs = memo(function EditInputs({
  currentType,
  value,
  error,
  isSmall = false,
  isSaving = false,
  enumValues,
  typeOptions = MONGO_TYPE_OPTIONS,
  autoFocus = true,
  dateCodec,
  onTypeChange,
  onValueChange,
  onKeyDown,
  multiline = false,
  booleanGroup = false
}: EditInputsProps): React.JSX.Element {
  const booleanOptions = [
    { value: 'true', label: 'true' },
    { value: 'false', label: 'false' }
  ];

  // The combobox shows for a string type when enum values are available. A text of several
  // lines takes the text area, not the suggestions.
  const showEnumCombobox =
    currentType === 'string' && enumValues && enumValues.length > 0 && !multiline;

  const inputHeight = isSmall ? 'h-6' : 'h-7';
  // One size in both modes. Compact carries its density in `inputHeight` and `inputPx`.
  const inputText = 'text-10';
  const inputPx = isSmall ? 'px-1.5' : 'px-2';
  const selectSize = isSmall ? ('xs' as const) : ('sm' as const);

  return (
    <>
      <Select
        value={currentType}
        onChange={(val) => onTypeChange(val as EditInputType)}
        disabled={isSaving}
        selectSize={selectSize}
        className={isSmall ? 'min-w-[72px]' : 'min-w-[100px]'}
        triggerClassName={EDIT_SELECT_SURFACE}
        options={typeOptions}
        disableFocusRing={true}
        data-testid="edit-type"
      />

      {currentType === 'boolean' && booleanGroup ? (
        // One row of true and false; neither is chosen until the value is one.
        <div data-testid="edit-boolean" className="shrink-0 w-24">
          <SegmentedGroup<'true' | 'false' | ''>
            options={[
              { key: 'true', label: 'true' },
              { key: 'false', label: 'false' }
            ]}
            value={value === true ? 'true' : value === false ? 'false' : ''}
            onChange={(key) => onValueChange(key === 'true')}
            size="xs"
            fill
            disabled={isSaving}
            ariaLabel="Value"
            testIdPrefix="edit-boolean"
          />
        </div>
      ) : currentType === 'boolean' ? (
        <Select
          value={String(value)}
          onChange={(val) => onValueChange(val === 'true')}
          disabled={isSaving}
          className="shrink-0 w-20"
          selectSize={selectSize}
          triggerClassName={EDIT_SELECT_SURFACE}
          options={booleanOptions}
          // A query parameter with no value yet shows no choice; a cell always has one.
          placeholder="Choose"
          disableFocusRing={true}
          data-testid="edit-boolean"
        />
      ) : currentType === 'null' || currentType === 'default' ? (
        // The type choice already says NULL or DEFAULT: no second box repeats it (one fact,
        // one mark). The mark stays for a screen reader's and a test's sake.
        <span className="sr-only" data-testid={`edit-${currentType}`}>
          {currentType === 'default'
            ? 'DEFAULT'
            : typeOptions === MONGO_TYPE_OPTIONS
              ? 'null'
              : 'NULL'}
        </span>
      ) : showEnumCombobox ? (
        <EnumCombobox
          value={formatValueForInput(value, currentType)}
          enumValues={enumValues}
          error={error}
          isSaving={isSaving}
          inputClassName={`${inputPx} ${inputText} ${inputHeight}`}
          autoFocus={autoFocus}
          onValueChange={onValueChange}
          onKeyDown={onKeyDown}
        />
      ) : currentType === 'date' ? (
        <DateInput
          // A codec's text is the field's own: MongoDB's ISO rewrite would change it.
          value={dateCodec ? String(value ?? '') : formatValueForInput(value, currentType)}
          {...(dateCodec ? { codec: dateCodec } : {})}
          error={error}
          isSaving={isSaving}
          inputClassName={`${inputPx} ${inputText} ${inputHeight}`}
          autoFocus={autoFocus}
          onValueChange={onValueChange}
          onKeyDown={onKeyDown}
        />
      ) : multiline && (currentType === 'string' || currentType === 'json') ? (
        // Several lines: it grows to a height, then scrolls, so the grid stays in view.
        <textarea
          autoComplete="off"
          data-testid="edit-value"
          value={formatValueForInput(value, 'string')}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={onKeyDown}
          rows={4}
          className={cn(
            'border font-mono min-w-0 flex-1 transition-colors rounded-md outline-none resize-y max-h-40 py-1',
            EDIT_FIELD_SURFACE,
            error ? EDIT_FIELD_BORDER_ERROR : EDIT_FIELD_BORDER,
            inputPx,
            inputText
          )}
          style={{ color: 'var(--color-foreground)' }}
          disabled={isSaving}
          autoFocus={autoFocus}
        />
      ) : (
        <input
          autoComplete="off"
          type="text"
          data-testid="edit-value"
          // A JSON node's text is a string to the input.
          value={formatValueForInput(value, currentType === 'json' ? 'string' : currentType)}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            typeOptions === MONGO_TYPE_OPTIONS && currentType !== 'json'
              ? getPlaceholder(currentType)
              : ''
          }
          className={cn(
            'border font-mono min-w-0 flex-1 transition-colors rounded-md outline-none',
            EDIT_FIELD_SURFACE,
            error ? EDIT_FIELD_BORDER_ERROR : EDIT_FIELD_BORDER,
            inputPx,
            inputText,
            inputHeight
          )}
          style={{ color: 'var(--color-foreground)' }}
          title={error}
          aria-invalid={error ? true : undefined}
          disabled={isSaving}
          autoFocus={autoFocus}
        />
      )}
    </>
  );
});
