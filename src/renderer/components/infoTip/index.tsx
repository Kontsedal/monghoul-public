import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdHelpOutline } from 'react-icons/md';

interface TooltipPos {
  top: number;
  left: number;
  placement: 'above' | 'below';
}

/**
 * A hover and focus help bubble on the words it explains. The trigger is a real `<button>`, so
 * keyboard users can reach the text, at the cost of one tab stop per tip; `aria-describedby` reads
 * it out.
 *
 * The label is the trigger, marked with a dashed underline, not a ⓘ beside it: the whole word is
 * the target, a screen reader announces "Current, button" and then the description, and a metric
 * row carries no extra glyph. The underline is a quieter sign than an icon, but a known one.
 *
 * - `underline="hover"`: the cluster monitor's rows, where forty underlines would be the busiest
 *   marks on screen. The line shows at 40% while the row (`group/metric`) is hovered and fully on
 *   hover or focus of the words.
 * - `underline="none"`: the plan view's labels and headings. No line at all; keyboard focus draws a
 *   ring.
 *
 * Both keep `cursor-help` and the tab stop. The icon form remains for a label already inside
 * another control, where wrapping would nest a button in a button (`slowQueriesCells.tsx`).
 */
export const InfoTip = ({
  text,
  children,
  className,
  underline = 'always'
}: {
  text: string;
  /** The words this explains. They become the trigger, marked with a dashed underline. */
  children?: React.ReactNode;
  /** For the wrapper's own layout needs — `truncate`, `min-w-0`. Never for its colour or type. */
  className?: string;
  /**
   * `hover`: no underline at rest; 40% while an ancestor `group/metric` is hovered, full on hover
   * or focus of the words. Only for dense rows where forty underlines are the noise.
   * `none`: no line at all; keyboard focus draws a ring. For a surface whose design forbids a line
   * under a label (the plan view).
   */
  underline?: 'always' | 'hover' | 'none';
}) => {
  const iconRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState<TooltipPos | null>(null);
  const tooltipId = `infotip${useId()}`;

  const computePosition = useCallback(() => {
    if (!iconRef.current || !tooltipRef.current) return;

    const iconRect = iconRef.current.getBoundingClientRect();
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const tooltipWidth = tooltipRect.width;
    const tooltipHeight = tooltipRect.height;
    const margin = 8;
    const gap = 6;

    // Horizontal: center on icon, clamp to viewport
    const centerX = iconRect.left + iconRect.width / 2;
    const minLeft = tooltipWidth / 2 + margin;
    const maxLeft = window.innerWidth - tooltipWidth / 2 - margin;
    const left = Math.max(minLeft, Math.min(maxLeft, centerX));

    // Vertical: prefer above, flip below if not enough space
    const spaceAbove = iconRect.top - margin;
    const spaceBelow = window.innerHeight - iconRect.bottom - margin;

    let placement: 'above' | 'below';
    let top: number;

    if (spaceAbove >= tooltipHeight + gap) {
      placement = 'above';
      top = iconRect.top - gap;
    } else if (spaceBelow >= tooltipHeight + gap) {
      placement = 'below';
      top = iconRect.bottom + gap;
    } else {
      // Neither side fits perfectly — pick whichever has more space
      if (spaceAbove >= spaceBelow) {
        placement = 'above';
        top = iconRect.top - gap;
      } else {
        placement = 'below';
        top = iconRect.bottom + gap;
      }
    }

    // A tip taller than the room on either side stays inside the window, over its trigger if it
    // must: a long one (the plan view's legend) in a short window would run past the top.
    if (placement === 'above') top = Math.max(top, tooltipHeight + margin);
    else top = Math.min(top, window.innerHeight - tooltipHeight - margin);

    setPos({ top, left, placement });
  }, []);

  // Recompute after the tooltip mounts so we have its actual dimensions
  useLayoutEffect(() => {
    if (visible) computePosition();
  }, [visible, computePosition]);

  const show = useCallback(() => setVisible(true), []);
  const hide = useCallback(() => {
    setVisible(false);
    setPos(null);
  }, []);

  /*
   * An open tip takes Escape before the modal around it (`keybindings/escapeClaims.ts`). It takes
   * it wherever the focus is, so a tip opened by hover can be dismissed without moving the
   * pointer. The button's own `onKeyDown` stays for a tip rendered with no keybinding dispatcher.
   */
  useEscapeClaim(visible, () => {
    hide();
    return true;
  });

  return (
    <button
      type="button"
      ref={iconRef}
      /*
       * Only the ICON form needs a name of its own. With `children` the label inside IS the
       * accessible name, and an `aria-label` here would replace the very word the tip is about.
       */
      aria-label={children ? undefined : 'More information'}
      aria-expanded={visible}
      aria-describedby={visible ? tooltipId : undefined}
      className={cn(
        children && underline === 'none'
          ? 'cursor-help rounded-sm outline-none focus-visible:ring-1 focus-visible:ring-border-focus'
          : children
            ? /*
               * `text-decoration` rather than a `border-b`: it follows the glyphs, it wraps with
               * the text, and it inherits the label's own colour, so this drops into a `text-10
               * font-mono` row or a `text-sm` heading without being told either. At 40% of the
               * current colour it is a hint; hover and keyboard focus take it to full strength.
               */
              'cursor-help underline decoration-dashed decoration-1 underline-offset-2 ' +
              (underline === 'hover'
                ? '[text-decoration-color:transparent] ' +
                  'group-hover/metric:[text-decoration-color:color-mix(in_srgb,currentColor_40%,transparent)] '
                : '[text-decoration-color:color-mix(in_srgb,currentColor_40%,transparent)] ') +
              'hover:[text-decoration-color:currentColor] ' +
              'focus-visible:[text-decoration-color:currentColor] ' +
              'transition-[text-decoration-color] duration-150'
            : 'inline-flex items-center',
        className
      )}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onClick={visible ? hide : show}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && visible) {
          e.stopPropagation();
          hide();
        }
      }}
    >
      {children ?? (
        <MdHelpOutline
          size={12}
          className="cursor-help opacity-40 hover:opacity-80 transition-opacity text-foreground-tertiary"
        />
      )}
      {visible &&
        createPortal(
          <div
            ref={tooltipRef}
            id={tooltipId}
            role="tooltip"
            className="fixed pointer-events-none px-3 py-2 text-11 leading-relaxed rounded whitespace-pre-line w-[280px] z-tooltip bg-background-tertiary border border-border text-foreground-secondary"
            style={{
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              transform:
                pos?.placement === 'below' ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
              // Hide until positioned to prevent flash at wrong location
              opacity: pos ? 1 : 0
            }}
          >
            {text}
          </div>,
          document.body
        )}
    </button>
  );
};
