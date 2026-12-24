/**
 * A menu row's submenu: a second menu in a portal beside its parent row.
 * The keyboard reaches its rows: ArrowRight or Enter on the parent opens it with the focus on its
 * first row, the arrows move inside it, Enter runs a row, and ArrowLeft or Escape closes it and
 * gives the focus back to the parent (the keys are the menu's own handler, `index.tsx`). A
 * disabled row says why it is off, as in the main menu.
 */
import { cn } from '@renderer/utils/cn';
import type React from 'react';
import { createPortal } from 'react-dom';
import type { MenuItem } from './menu.types';
import { CheckMark, menuItemClasses, menuRowRole } from './menuItemStyles';
import { canFocus } from './menuNavigation';
import { submenuPosition } from './menuPosition';

export interface MenuSubmenuProps {
  parentItem: MenuItem;
  /** The parent row: the submenu opens beside it. */
  parentEl: HTMLElement;
  minWidth: number;
  maxHeight: number;
  /** The row of the submenu with the keyboard focus, or -1. */
  focusedIndex: number;
  submenuRef: React.RefObject<HTMLDivElement | null>;
  childRefs: React.MutableRefObject<(HTMLButtonElement | null)[]>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocusChild: (index: number) => void;
  /** Run a row: its handler, then the menu closes. */
  onActivate: (child: MenuItem, e: React.MouseEvent) => void;
}

export function MenuSubmenu({
  parentItem,
  parentEl,
  minWidth,
  maxHeight,
  focusedIndex,
  submenuRef,
  childRefs,
  onMouseEnter,
  onMouseLeave,
  onFocusChild,
  onActivate
}: MenuSubmenuProps): React.ReactPortal | null {
  const children = parentItem.children ?? [];
  const rows = children.filter((c) => !c.separator).length;
  const separators = children.length - rows;
  const estimatedHeight = rows * 32 + separators * 9 + 8;
  const { left, top } = submenuPosition(
    parentEl.getBoundingClientRect(),
    minWidth,
    estimatedHeight
  );

  return createPortal(
    <div
      ref={submenuRef}
      role="menu"
      aria-label={typeof parentItem.label === 'string' ? parentItem.label : undefined}
      style={{
        position: 'fixed',
        left,
        top,
        minWidth: `${minWidth}px`,
        maxHeight: `${maxHeight}px`,
        zIndex: 'var(--z-submenu)'
      }}
      className="border rounded-lg overflow-y-auto overflow-x-hidden backdrop-blur-sm animate-context-menu-in bg-background-tertiary border-border text-foreground"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="py-1">
        {children.map((child, index, all) => {
          if (child.separator) {
            return (
              <hr
                key={child.id}
                className="border-0 my-1 mx-2 h-px bg-[linear-gradient(to_right,transparent,var(--color-border),transparent)]"
              />
            );
          }
          const reasonId = child.disabledReason ? `menuitem-reason-${child.id}` : undefined;
          // The reason shows under the label, once a menu (`index.tsx`'s rule).
          const showReason =
            !!child.disabled &&
            !!child.disabledReason &&
            !all
              .slice(0, index)
              .some((c) => c.disabled && c.disabledReason === child.disabledReason);
          return (
            <div
              key={child.id}
              data-testid={`menu-item-${child.id}`}
              className={menuItemClasses(child, {
                allowActive: false,
                focused: focusedIndex === index
              })}
              style={{ width: 'calc(100% - 4px)' }}
            >
              <button
                type="button"
                ref={(el) => {
                  childRefs.current[index] = el;
                }}
                {...menuRowRole(child)}
                aria-label={typeof child.label === 'string' ? child.label : undefined}
                aria-disabled={child.disabled}
                aria-describedby={reasonId}
                title={showReason ? undefined : child.disabledReason}
                tabIndex={focusedIndex === index ? 0 : -1}
                onFocus={() => onFocusChild(index)}
                onClick={(e) => {
                  if (child.disabled) return;
                  e.stopPropagation();
                  onActivate(child, e);
                }}
                // A row with a reason stays focusable, so the reason can be read.
                disabled={child.disabled && !canFocus(child)}
                className="flex items-center gap-2 flex-1 min-w-0 px-2 py-1.5 outline-none focus:outline-none"
              >
                {child.checkbox && <CheckMark on={child.checked === true} boxed={child.keepOpen} />}
                {child.icon && (
                  <span
                    className={cn(
                      'flex-shrink-0 w-4 h-4 flex items-center justify-center',
                      child.danger ? 'text-error' : 'text-foreground-tertiary'
                    )}
                    aria-hidden="true"
                  >
                    {child.icon}
                  </span>
                )}
                <span className="flex flex-col flex-1 min-w-0 text-left">
                  <span
                    className="truncate font-medium"
                    title={typeof child.label === 'string' ? child.label : undefined}
                  >
                    {child.label}
                  </span>
                  {reasonId && showReason && (
                    <span
                      id={reasonId}
                      // The row's opacity dims the reason too: in the full foreground it still
                      // reads, beside the faint label of the row that is off.
                      className="text-11 whitespace-normal text-foreground"
                      data-testid={`menu-reason-${child.id}`}
                    >
                      {child.disabledReason}
                    </span>
                  )}
                </span>
                {child.shortcut && (
                  <span className="flex-shrink-0 text-11 font-mono tracking-tight text-foreground-tertiary">
                    {child.shortcut}
                  </span>
                )}
                {reasonId && !showReason && (
                  <span id={reasonId} className="sr-only">
                    {child.disabledReason}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>,
    document.body
  );
}
