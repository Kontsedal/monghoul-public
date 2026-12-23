/**
 * Color input — editable swatch + hex input + native picker
 * Extracted for reuse across theme editor views.
 */

import { colorFieldLabel } from '@renderer/features/themeEditor/themeEditorPanel.colorFilter';
import { Button } from '@renderer/primitives/form/button';
import { useCallback, useEffect, useRef, useState } from 'react';
import { HexColorPicker } from 'react-colorful';
import { createPortal } from 'react-dom';
import { MdColorize } from 'react-icons/md';

/**
 * The EyeDropper API, feature-detected: WebView2 (Windows) has it, WKWebView (macOS) does not,
 * and TypeScript's DOM lib types neither. Where it is absent the button simply does not render,
 * so no platform shows a control that cannot work.
 */
interface EyeDropperResult {
  sRGBHex: string;
}
type EyeDropperConstructor = new () => { open(): Promise<EyeDropperResult> };

const eyeDropper = (
  typeof window !== 'undefined'
    ? (window as { EyeDropper?: EyeDropperConstructor }).EyeDropper
    : undefined
) as EyeDropperConstructor | undefined;

/**
 * The picker's recently used row, which every colour picker in the theme editor shows: one list
 * for the token fields, the type colours, the New theme form and the regeneration seeds.
 * Required, so a new caller cannot leave its picker out of the list.
 */
export interface RecentColorProps {
  /** The recently used colours, newest first. */
  recentColors: readonly string[];
  /** A colour the user set: a drag's end, a typed hex on blur, the eyedropper, a recent swatch. */
  onColorUsed: (color: string) => void;
}

interface ColorInputProps extends RecentColorProps {
  value: string;
  /**
   * `live` is true for a picker drag, which sends one change per pointer move. The hex field and
   * the eyedropper send finished values, so they leave it off.
   */
  onChange: (color: string, live?: boolean) => void;
  /** The end of a picker drag, so a caller can keep the whole drag as one undo step. */
  onChangeEnd?: () => void;
  label: string;
  /** The text the label row shows in place of the token's name (a type's uses). */
  displayLabel?: string;
  /** Compact mode hides the label row */
  compact?: boolean;
  /** Called when user hovers the swatch — used for "highlight in UI" feature */
  onSwatchHoverStart?: (colorKey: string, currentValue: string) => void;
  onSwatchHoverEnd?: () => void;
  /**
   * The user is working in this field: its picker is open or its hex field has the focus. A
   * filtered list keeps an active field until the interaction ends.
   */
  onActiveChange?: (active: boolean) => void;
}

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export function ColorInput({
  value,
  onChange,
  onChangeEnd,
  label,
  displayLabel,
  compact,
  onSwatchHoverStart,
  onSwatchHoverEnd,
  recentColors,
  onColorUsed,
  onActiveChange
}: ColorInputProps): React.JSX.Element {
  const [text, setText] = useState(value || '#000000');
  const [pickerOpen, setPickerOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  /** The last colour of a picker drag, reported as used when the drag ends. */
  const draggedRef = useRef<string | null>(null);
  /** The hex field's value when it took the focus, so a blur reports only a changed colour. */
  const focusedValueRef = useRef<string | null>(null);
  /** The colour when the picker opened: what Escape puts back. */
  const openedValueRef = useRef<string | null>(null);
  // The latest value and setter, for the document listener the open picker adds once.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  /**
   * Escape ends the picker as a cancel: the colour from before the picker opened comes back as
   * one finished change, the drag in progress is dropped, and nothing counts as a used colour.
   * A click outside the picker keeps the colour.
   */
  const cancelPicker = useCallback(() => {
    const before = openedValueRef.current;
    draggedRef.current = null;
    openedValueRef.current = null;
    setPickerOpen(false);
    if (before && before.toLowerCase() !== (latest.current.value || '').toLowerCase()) {
      latest.current.onChange(before);
      setText(before);
    }
  }, []);
  const hasRecent = recentColors.length > 0;

  const [hexFocused, setHexFocused] = useState(false);
  const active = pickerOpen || hexFocused;
  // The latest callback, so a new arrow from the parent on every render does not re-run the effect.
  const onActiveChangeRef = useRef(onActiveChange);
  onActiveChangeRef.current = onActiveChange;
  useEffect(() => {
    if (!active) return;
    onActiveChangeRef.current?.(true);
    // The end of the interaction, or the field going away in the middle of one.
    return () => onActiveChangeRef.current?.(false);
  }, [active]);

  useEffect(() => {
    setText(value || '#000000');
  }, [value]);

  useEffect(() => {
    if (!pickerOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        ref.current &&
        !ref.current.contains(e.target as Node) &&
        pickerRef.current &&
        !pickerRef.current.contains(e.target as Node)
      ) {
        setPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelPicker();
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [pickerOpen, cancelPicker]);

  const handleTextChange = (v: string) => {
    setText(v);
    if (HEX_COLOR.test(v)) {
      onChange(v);
    }
  };

  /*
   * A blur records the colour the field COMMITTED, not its text. A half-typed hex goes back to
   * the last valid colour, which the typing already applied, so that colour is the used one.
   */
  const handleBlur = () => {
    const committed = value || '#000000';
    if (!HEX_COLOR.test(text)) setText(committed);
    const before = focusedValueRef.current;
    focusedValueRef.current = null;
    if (before !== null && committed.toLowerCase() !== before.toLowerCase()) onColorUsed(committed);
  };

  /** Escape in the hex field puts back the colour it had at the focus, and records nothing. */
  const handleHexKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape') return;
    const before = focusedValueRef.current;
    if (before === null) return;
    setText(before);
    if (before.toLowerCase() !== (value || '#000000').toLowerCase()) onChange(before);
  };

  const [dropdownPos, setDropdownPos] = useState({ top: 0, left: 0 });
  const updatePos = useCallback(() => {
    if (!ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    // A swatch low in the scroll list has no room below it: flip the picker above it.
    const pickerHeight = hasRecent ? 236 : 200;
    const top =
      rect.bottom + 4 + pickerHeight > window.innerHeight
        ? rect.top - pickerHeight - 4
        : rect.bottom + 4;
    const left = Math.min(rect.left, window.innerWidth - 200);
    setDropdownPos({ top: Math.max(8, top), left: Math.max(8, left) });
  }, [hasRecent]);

  useEffect(() => {
    if (!pickerOpen) return;
    updatePos();
    // The picker is positioned in viewport coordinates against the swatch it belongs to, and the
    // colour list it sits in scrolls, so it has to follow its row. Capturing, because the scroll
    // happens on the list, not on
    // `window`. `AddStageMenu` solved the same problem the same way (`addStageMenu.tsx:105`).
    window.addEventListener('scroll', updatePos, true);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('scroll', updatePos, true);
      window.removeEventListener('resize', updatePos);
    };
  }, [pickerOpen, updatePos]);

  const labelFormatted = displayLabel ?? colorFieldLabel(label);

  return (
    <div ref={ref} className="flex items-center gap-2 group">
      <button
        type="button"
        className="w-6 h-6 rounded border flex-shrink-0 cursor-pointer transition-[transform,border-color] hover:scale-110"
        style={{
          backgroundColor: value || '#000000',
          borderColor: 'var(--color-border)',
          padding: 0
        }}
        title={onSwatchHoverStart ? `${labelFormatted} — hover to highlight in UI` : labelFormatted}
        aria-label={`${label} color: ${value}. Click to open picker`}
        aria-expanded={pickerOpen}
        aria-haspopup="true"
        onClick={() => {
          if (pickerOpen) {
            setPickerOpen(false);
            return;
          }
          openedValueRef.current = value || '#000000';
          setPickerOpen(true);
        }}
        onMouseEnter={() => onSwatchHoverStart?.(label, value || '#000000')}
        onMouseLeave={() => onSwatchHoverEnd?.()}
        // The swatch, named like the hex field below: the demo video hovers it by token.
        data-testid={`theme-color-swatch-${label}`}
      />
      <div className="flex-1 min-w-0">
        {!compact && (
          <div
            className="text-10 leading-tight truncate"
            style={{ color: 'var(--color-foreground-tertiary)' }}
            title={labelFormatted}
          >
            {labelFormatted}
          </div>
        )}
        <input
          autoComplete="off"
          type="text"
          value={text}
          onChange={(e) => handleTextChange(e.target.value)}
          onFocus={() => {
            focusedValueRef.current = value || '#000000';
            setHexFocused(true);
          }}
          onBlur={() => {
            handleBlur();
            setHexFocused(false);
          }}
          onKeyDown={handleHexKeyDown}
          /*
           * A name and a focus ring, because `refineTheme.tsx` renders 49 of these: the label above
           * is a `<div>`, so without them there are 49 silent, invisible tab stops. A ring, not the
           * global outline, because the input is borderless inside a bordered row; `aria-label`,
           * because the row has no stable id for a `<label htmlFor>`.
           */
          aria-label={`${labelFormatted} hex value`}
          className="w-full min-w-0 text-11 font-mono bg-transparent outline-none rounded-sm focus-visible:ring-1 focus-visible:ring-[var(--color-border-focus)]"
          style={{ color: 'var(--color-foreground-secondary)' }}
          maxLength={7}
          // An input's intrinsic width comes from `size`, which defaults to 20 characters, and
          // that floor survives `w-full` and would push the field past a narrow drawer. The
          // value is `#aabbcc`, so seven is the honest number.
          size={7}
          // The hex field, named after the colour it sets. `label` is the theme token's own name
          // — `Brand`, `Background`, `foregroundSecondary` — so this stays correct when the
          // visible text changes, and `labelFormatted` splits it for display only.
          data-testid={`theme-color-${label}`}
        />
      </div>

      {pickerOpen &&
        createPortal(
          <div
            ref={pickerRef}
            // A portal is outside the panel's DOM. The attribute keeps Cmd+S the theme editor's
            // while the focus is in the picker (`keybindingProvider.tsx`).
            data-kb-context="themeEditor"
            className="animate-popover-in fixed z-popover border rounded-lg p-2.5"
            style={{
              top: dropdownPos.top,
              left: dropdownPos.left,
              backgroundColor: 'var(--color-background-tertiary)',
              borderColor: 'var(--color-border)'
            }}
          >
            <HexColorPicker
              color={value || '#000000'}
              onChange={(c) => {
                draggedRef.current = c;
                onChange(c, true);
                setText(c);
              }}
              onChangeEnd={() => {
                onChangeEnd?.();
                if (draggedRef.current) onColorUsed(draggedRef.current);
                draggedRef.current = null;
              }}
              style={{ width: 180, height: 160 }}
            />
            {/*
             * The colours set last, on any field, so one colour can go on several tokens without
             * typing its hex again. A click sets the colour as a finished value, one undo step.
             */}
            {hasRecent && (
              <div className="mt-2 w-[180px]" data-testid="theme-color-recent">
                <div className="text-10 text-foreground-tertiary mb-1">Recent</div>
                <div className="flex gap-1">
                  {recentColors.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className="w-5 h-5 rounded border cursor-pointer transition-transform hover:scale-110 focus-visible:ring-1 focus-visible:ring-[var(--color-border-focus)]"
                      style={{ backgroundColor: c, borderColor: 'var(--color-border)', padding: 0 }}
                      title={c}
                      aria-label={`Use ${c}`}
                      data-testid={`theme-color-recent-${c}`}
                      onClick={() => {
                        onChange(c);
                        setText(c);
                        onColorUsed(c);
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
            {/*
             * Inside the picker rather than on the row: 49 rows exist, and a per-row button would
             * reserve its width whether or not a pointer was near, which `layout:check` flags at
             * 760px. The picker is where a colour is being chosen, so the dropper is discoverable
             * at the moment it is useful.
             */}
            {eyeDropper && (
              <Button
                variant="ghost"
                size="xs"
                className="mt-2 w-full"
                onClick={async () => {
                  try {
                    const result = await new eyeDropper().open();
                    if (result?.sRGBHex) {
                      onChange(result.sRGBHex);
                      setText(result.sRGBHex);
                      onColorUsed(result.sRGBHex);
                    }
                  } catch {
                    // Escape closes the dropper — a cancel, not an error.
                  }
                }}
              >
                <MdColorize size={12} />
                Pick from screen
              </Button>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
