import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface HoverPopoverProps {
  /** Content rendered inside the floating card */
  content: ReactNode;
  /** Trigger element (wrapped in a span) */
  children: ReactNode;
  /** Delay in ms before showing (default 300) */
  delay?: number;
  /** Min width of the popover card */
  minWidth?: number;
  /** Classes of the trigger's span: a trigger that may shrink in a flex row needs `min-w-0`. */
  triggerClassName?: string;
}

export const HoverPopover = ({
  content,
  children,
  delay = 300,
  minWidth = 160,
  triggerClassName
}: HoverPopoverProps) => {
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, above: false });
  const triggerRef = useRef<HTMLSpanElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const show = useCallback(() => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      if (triggerRef.current) {
        const rect = triggerRef.current.getBoundingClientRect();
        const gap = 6;

        // Horizontal: center below trigger, clamp to viewport
        let left = rect.left + rect.width / 2 - minWidth / 2;
        left = Math.max(8, Math.min(left, window.innerWidth - minWidth - 8));

        // Vertical: prefer below, flip above if not enough space
        const spaceBelow = window.innerHeight - rect.bottom;
        const above = spaceBelow < 120;
        const top = above ? rect.top - gap : rect.bottom + gap;

        setPosition({ left, top, above });
      }
      setVisible(true);
    }, delay);
  }, [delay, minWidth]);

  const hide = useCallback(() => {
    clearTimeout(timeoutRef.current);
    setVisible(false);
  }, []);

  return (
    <>
      {/* The trigger wraps arbitrary children, so it cannot be an interactive element itself —
          whatever it holds may already be a button. onFocus/onBlur are the keyboard half: React
          routes them through focusin/focusout, which bubble, so tabbing to a focusable child opens
          the popover the same way hovering does. */}
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: see above -- the trigger cannot BE an interactive element, and the keyboard half is the paired onFocus/onBlur. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: as above. */}
      <span
        ref={triggerRef}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        className={triggerClassName ? `cursor-default ${triggerClassName}` : 'cursor-default'}
      >
        {children}
      </span>
      {visible &&
        createPortal(
          <div
            className="animate-popover-in fixed z-popover rounded-lg border pointer-events-none bg-background-tertiary border-border backdrop-blur-[8px]"
            style={{
              left: position.left,
              top: position.top,
              transform: position.above ? 'translateY(-100%)' : undefined,
              minWidth
            }}
          >
            <div className="p-2.5 space-y-1.5">{content}</div>
          </div>,
          document.body
        )}
    </>
  );
};
