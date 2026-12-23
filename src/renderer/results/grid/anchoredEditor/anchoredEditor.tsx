/**
 * The anchored editor's layer: the field over the cell under edit, and one floating panel beside it
 * holding the enum list or calendar, the refusal line and the toolbar.
 *
 * - The field stays on the cell; a wider or taller editor grows over the next cells, never into the
 *   grid's flow.
 * - Below the cell by default; above it near the bottom edge, with the panel's parts reversed so
 *   the refusal line stays next to the field.
 * - Left edges align; at the clip's right edge the right edges align.
 * - The layer is `max-content` wide, so `placeLayer` measures it once; the refusal line adds at
 *   most 220 px and wraps.
 * - Alt+Down opens the type chip's list. Escape outside the field calls `onEscape`; the chip's open
 *   list closes first.
 * - A press on the layer's buttons, the type chip or the calendar keeps focus in the field.
 *   `onBlurOutside` fires one task after focus leaves for somewhere not the layer's own (the chip's
 *   list is in a portal).
 *
 * `useAnchorRect` measures the anchor and `placeLayer` picks the side, edge and shift.
 */
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { type ReactNode, type Ref, useId } from 'react';
import type { EditCommit } from './toolbar';

/** A box in the coordinates of the layer's host. */
export interface LayerRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The ids the field points to: the line a screen reader hears, and the refusal when there is one. */
interface LayerFieldIds {
  describedBy: string;
  errorId: string | undefined;
}

export interface AnchoredEditorProps {
  /** The cell under edit, in the host's coordinates. */
  anchor: LayerRect;
  side?: 'below' | 'above';
  align?: 'left' | 'right';
  /** The field's width when it is not the cell's: the 320 px text box, the boolean group. */
  fieldWidth?: number;
  /** The field has a height of its own (the text box), not the cell's. */
  fieldGrows?: boolean;
  /** The layer's largest width: the clip's width less 16 px on a narrow panel. */
  maxWidth?: number | undefined;
  /** The move in px that keeps the layer inside the clip (`placeLayer`). */
  shift?: number;
  /** The panel's own move into the clip, when the field stays on its cut cell. */
  panelShift?: number;
  /** How much of the field is cut on each side: where its cell is cut (`placeLayer`). */
  cut?: { left: number; right: number; top: number };
  /** The layer's largest height on a short panel; its box then scrolls. */
  maxHeight?: number | undefined;
  /** The cell is out of view: the layer hides and keeps its field. */
  hidden?: boolean;
  /** The content is wider than `maxWidth`: the layer's box scrolls (`placeLayer`). */
  scrolls?: boolean;
  /** The layer's root, which `useAnchorRect` measures. */
  ref?: Ref<HTMLDivElement>;
  /** The focus left the layer for a place that is not the layer's own. */
  onBlurOutside?: () => void;
  /**
   * Escape on a control of the layer that is not the field, such as Cancel or the type chip: the
   * edit cancels, as Escape in the field does. A chip's open list claims the key first.
   */
  onEscape?: () => void;
  /**
   * A key in the layer before the layer's own keys, for a field with no key handler of its own
   * (the boolean group's radios). True when it took the key.
   */
  onFieldKey?: (e: React.KeyboardEvent) => boolean;
  /**
   * A key in the layer while it is hidden: the owner scrolls the cell back into view.
   * The field keeps its focus and its text while hidden.
   */
  onReveal?: () => void;
  /**
   * The panel asks for a look: a click away left a changed MongoDB edit open, so its toolbar
   * flashes in the warning colour for a moment.
   */
  attention?: boolean;
  /** The field, given the ids it points to with `aria-describedby` and `aria-errormessage`. */
  field: (ids: LayerFieldIds) => ReactNode;
  /** What drops from the field: the enum list or the calendar. */
  drop?: ReactNode;
  /** A refusal at commit: one line under the field, in the error colour. */
  error?: string | undefined;
  /** What a screen reader hears with the field (`editHint`). */
  hint: string;
  toolbar: ReactNode;
}

/** The panel's width floor when the field is wider: the text box's width. */
const PANEL_MIN_WIDTH = 320;

/** The refusal line wraps to at least this width, so a long reason is not one word a line. */
const ERROR_MIN_WIDTH = 220;

export function AnchoredEditor({
  anchor,
  side = 'below',
  align = 'left',
  fieldWidth,
  fieldGrows = false,
  maxWidth,
  field,
  drop,
  error,
  hint,
  toolbar,
  shift = 0,
  panelShift = 0,
  cut,
  maxHeight,
  hidden = false,
  scrolls = false,
  ref,
  onBlurOutside,
  onEscape,
  onFieldKey,
  onReveal,
  attention = false
}: AnchoredEditorProps): React.JSX.Element {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = error ? `${id}-error` : undefined;
  const above = side === 'above';
  const right = align === 'right';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the layer never takes the focus; it reads the press and the blur that bubble from its own controls, the type chip's portal list included (family 7 of the a11y pitfalls page), and each control keeps its own keys
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: the same delegation: a press on a button keeps the focus in the field, Escape on a button cancels, and a blur out of the layer stages
    <div
      ref={ref}
      data-testid="anchored-editor"
      data-edit-layer-root
      data-side={side}
      data-align={align}
      data-hidden={hidden || undefined}
      className={cn(
        'absolute flex w-max gap-0.5',
        // Hidden by opacity, not visibility: a field under `visibility: hidden` loses the focus.
        hidden ? 'opacity-0 pointer-events-none' : 'pointer-events-auto',
        above ? 'flex-col-reverse' : 'flex-col',
        right ? 'items-end' : 'items-start',
        (maxHeight !== undefined || scrolls) && 'overflow-auto'
      )}
      style={{
        left: right ? anchor.left + anchor.width : anchor.left,
        top: above ? anchor.top + anchor.height : anchor.top,
        transform: `translate(${translateX(right, shift)}, ${above ? '-100%' : '0'})`,
        minWidth: Math.min(anchor.width, maxWidth ?? anchor.width),
        maxWidth,
        maxHeight
      }}
      onMouseDown={(e) => {
        if (!takesFocus(e.currentTarget, e.target)) e.preventDefault();
      }}
      onKeyDownCapture={(e) => {
        // A key in the hidden layer brings its anchor back first, in the capture phase: the field
        // stops Enter and Ctrl+Enter when it commits, so a bubbling handler never sees them. A
        // key that composes a character (IME) is the field's alone.
        if (!hidden || e.nativeEvent.isComposing || e.keyCode === 229) return;
        onReveal?.();
      }}
      onKeyDown={(e) => {
        // A key that composes a character (IME) is the field's: an Escape that drops a candidate
        // does not cancel the edit. WebKit gives such a key keyCode 229.
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (onFieldKey?.(e)) {
          e.stopPropagation();
          return;
        }
        // Alt+Down opens the type chip's list from the field, with the focus on it.
        if (e.altKey && e.key === 'ArrowDown') {
          const chip = e.currentTarget.querySelector<HTMLElement>(
            '[data-testid="edit-type"] [role="combobox"]'
          );
          if (!chip) return;
          e.preventDefault();
          e.stopPropagation();
          chip.focus();
          chip.click();
          return;
        }
        if (e.key !== 'Escape' || !onEscape || e.defaultPrevented) return;
        // The chip's open list takes Escape first.
        if (e.target instanceof Element && e.target.getAttribute('aria-expanded') === 'true')
          return;
        e.stopPropagation();
        onEscape();
      }}
      onBlur={(e) => {
        if (!onBlurOutside || hidden || !document.hasFocus()) return;
        if (isLayerOwn(e.currentTarget, e.relatedTarget)) return;
        // One task later, where the focus landed is known: a field that grew into the text box
        // took it back, and a press with no focus target leaves it on the page body.
        const layer = e.currentTarget;
        setTimeout(() => {
          const active = document.activeElement;
          if (active !== null && isLayerOwn(layer, active)) return;
          onBlurOutside();
        }, 0);
      }}
    >
      <div
        className="max-w-full shrink-0"
        style={{
          width: fieldWidth ?? anchor.width,
          height: fieldGrows ? undefined : anchor.height,
          ...(cut && (cut.left > 0 || cut.right > 0 || cut.top > 0)
            ? { clipPath: `inset(${cut.top}px ${cut.right}px 0 ${cut.left}px)` }
            : {})
        }}
      >
        {field({ describedBy: hintId, errorId })}
      </div>
      {/* As wide as its content, and at least the field's width up to 320 px: a toolbar under
          a wide tree value stays a toolbar, not a bar with its buttons at the far end. */}
      <div
        data-testid="anchored-editor-panel"
        data-attention={attention || undefined}
        className={cn(
          'flex rounded-lg border border-border bg-background-tertiary transition-[outline-color]',
          attention ? 'outline-2 outline-warning' : 'outline-2 outline-transparent',
          above ? 'flex-col-reverse' : 'flex-col',
          right ? 'self-end' : 'self-start'
        )}
        style={{
          minWidth: `min(100%, ${PANEL_MIN_WIDTH}px)`,
          ...(panelShift === 0 ? {} : { transform: `translateX(${panelShift}px)` })
        }}
      >
        {drop && (
          <div className={above ? 'border-t border-border' : 'border-b border-border'}>{drop}</div>
        )}
        {error && (
          <p
            id={errorId}
            role="alert"
            data-testid="edit-error"
            // `contain: inline-size`: the line adds its floor to the layer's width, not its text,
            // so a long reason wraps to the layer instead of making it wide.
            className={cn('m-0 px-2 text-11 text-error', above ? 'pb-1.5' : 'pt-1.5')}
            style={{
              minWidth: Math.min(ERROR_MIN_WIDTH, maxWidth ?? ERROR_MIN_WIDTH),
              contain: 'inline-size'
            }}
          >
            {error}
          </p>
        )}
        {toolbar}
      </div>
      <span id={hintId} className="sr-only">
        {hint}
      </span>
    </div>
  );
}

/** The layer's horizontal move: the right edge on the cell's, then the shift into the clip. */
function translateX(right: boolean, shift: number): string {
  if (shift === 0) return right ? '-100%' : '0';
  return right ? `calc(-100% + ${shift}px)` : `${shift}px`;
}

/**
 * A press on this element of the layer moves the focus: a field, a radio, or an element with a tab
 * stop. Only the layer's own elements count: the grid's keyboard host around it has a tab stop.
 */
function takesFocus(layer: Element, target: EventTarget): boolean {
  if (!(target instanceof Element)) return false;
  const focusable = target.closest(
    'input, textarea, select, [contenteditable="true"], [tabindex]:not([tabindex="-1"])'
  );
  return focusable !== null && layer.contains(focusable);
}

/**
 * Whether the focus went to a place that belongs to the layer: inside it, or in a list a `Select`
 * of the layer opened in a portal (`data-select-dropdown`).
 */
function isLayerOwn(layer: Element, next: EventTarget | null): boolean {
  if (!(next instanceof Element)) return false;
  return layer.contains(next) || next.closest('[data-select-dropdown]') !== null;
}

/**
 * The line a screen reader hears with the field: what commits, what cancels, and how to reach the
 * type choice when there is one.
 */
export function editHint({
  commit,
  multiline = false,
  typeChoice = false
}: {
  commit: EditCommit;
  multiline?: boolean;
  typeChoice?: boolean;
}): string {
  const verb = commit === 'Stage' ? 'stages' : 'saves';
  const parts = [`${multiline ? 'Ctrl Enter' : 'Enter'} ${verb}.`, 'Escape cancels.'];
  if (typeChoice) parts.push('Alt Down changes the type.');
  return parts.join(' ');
}
