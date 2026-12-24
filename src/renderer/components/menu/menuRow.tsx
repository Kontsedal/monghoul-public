import { cn } from '@renderer/utils/cn';
import type React from 'react';
import type { MenuItem } from './menu.types';
import { CheckMark, ChevronRight, menuItemClasses, menuRowRole, RadioMark } from './menuItemStyles';
import { canFocus } from './menuNavigation';
import type { useMenuFocus } from './useMenuFocus';

interface MenuRowProps {
  item: MenuItem;
  /** The row's place among the rows that take the focus. */
  index: number;
  /** The row shows its disabled reason under its label (`Menu` decides, once per reason). */
  showReason: boolean;
  /** The row's submenu, when it is the open one. */
  submenu: React.ReactNode;
  focus: ReturnType<typeof useMenuFocus>;
  onClose: () => void;
}

/** One row of a menu that is not a separator: the menu item button, its marks and its action. */
export function MenuRow({ item, index, showReason, submenu, focus, onClose }: MenuRowProps) {
  const { focusedIndex, openSubmenuId, setOpenSubmenuId } = focus;
  const isFocused = focusedIndex === index;
  const itemId = `menuitem-${item.id}`;
  const reasonId = item.disabled && item.disabledReason ? `menuitem-reason-${item.id}` : undefined;
  const hintId = item.hint ? `menuitem-hint-${item.id}` : undefined;
  const describedBy = [reasonId, hintId].filter(Boolean).join(' ') || undefined;
  const hasSubmenu = item.children && item.children.length > 0;

  const handleItemClick = (e: React.MouseEvent) => {
    if (item.disabled) return;
    if (item.children?.length) return;
    e.stopPropagation();
    focus.setFocusedIndex(index);
    item.onClick?.(e);
    if (!item.separator && !item.keepOpen) {
      onClose();
    }
  };

  const handleActionClick = (action: NonNullable<MenuItem['action']>) => (e: React.MouseEvent) => {
    e.stopPropagation();
    action.onClick(e);
    onClose();
  };

  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: hover-open for a submenu, over a mechanism the keyboard already covers completely -- ArrowRight and Enter open, ArrowLeft and Escape close, on the menu's own handler. The accessible control is the role=menuitem button inside.
    // biome-ignore lint/a11y/noStaticElementInteractions: as above.
    <div
      ref={
        hasSubmenu
          ? (el) => {
              focus.submenuParentRefs.current[item.id] = el;
            }
          : undefined
      }
      data-testid={`menu-item-${item.id}`}
      className={menuItemClasses(item, {
        focused: isFocused,
        submenuOpen: !!hasSubmenu && openSubmenuId === item.id
      })}
      style={{ width: 'calc(100% - 4px)' }}
      onMouseEnter={() => {
        // A disabled parent does not open its submenu.
        if (hasSubmenu && !item.disabled) {
          focus.enterSubmenu(item.id);
        } else if (openSubmenuId) {
          setOpenSubmenuId(null);
        }
      }}
      onMouseLeave={() => {
        if (hasSubmenu) {
          focus.leaveSubmenu();
        }
      }}
    >
      <button
        type="button"
        ref={(el) => {
          focus.itemRefs.current[index] = el;
        }}
        id={itemId}
        {...menuRowRole(item)}
        aria-label={typeof item.label === 'string' ? item.label : undefined}
        aria-disabled={item.disabled}
        aria-describedby={describedBy}
        aria-haspopup={hasSubmenu ? 'menu' : undefined}
        aria-expanded={hasSubmenu ? openSubmenuId === item.id : undefined}
        title={showReason ? undefined : item.disabledReason}
        onClick={handleItemClick}
        onFocus={() => focus.setFocusedIndex(index)}
        // A row with a reason stays focusable, so the reason can be read.
        disabled={item.disabled && !canFocus(item)}
        className="flex items-center gap-2 flex-1 min-w-0 px-2 py-1.5 outline-none focus:outline-none"
        tabIndex={isFocused ? 0 : -1}
      >
        {item.checkbox && <CheckMark on={item.checked === true} boxed={item.keepOpen} />}
        {item.radio && <RadioMark on={item.checked === true} />}
        {item.icon && (
          <span
            className={cn(
              'flex-shrink-0 w-4 h-4 flex items-center justify-center',
              item.danger ? 'text-error' : 'text-foreground-tertiary'
            )}
            aria-hidden="true"
          >
            {item.icon}
          </span>
        )}
        {/* Same `title` rule as the submenu row above. */}
        <span className="flex flex-col flex-1 min-w-0 text-left">
          <span
            className="truncate font-medium"
            title={typeof item.label === 'string' ? item.label : undefined}
          >
            {item.label}
          </span>
          {reasonId && showReason && (
            <span
              id={reasonId}
              // The row's opacity dims the reason too: in the full foreground it still reads,
              // beside the faint label of the row that is off.
              className="text-11 whitespace-normal text-foreground"
              data-testid={`menu-reason-${item.id}`}
            >
              {item.disabledReason}
            </span>
          )}
          {reasonId && !showReason && (
            <span id={reasonId} className="sr-only">
              {item.disabledReason}
            </span>
          )}
          {hintId && item.hintBelow && (
            // The second line of the row, as the reason above: `text-11 whitespace-normal`. The
            // `max-w-64` keeps a sentence from stretching the whole menu in a wide window.
            <span
              id={hintId}
              className="max-w-64 text-11 whitespace-normal text-foreground-secondary"
              data-testid={`menu-hint-${item.id}`}
            >
              {item.hint}
            </span>
          )}
        </span>
        {hintId && !item.hintBelow && (
          <span id={hintId} className="flex-shrink-0 text-11 text-foreground-tertiary">
            {item.hint}
          </span>
        )}
        {hasSubmenu ? (
          <ChevronRight />
        ) : (
          item.shortcut && (
            <span className="flex-shrink-0 text-11 font-mono tracking-tight text-foreground-tertiary">
              <span className="sr-only">Keyboard shortcut: </span>
              {item.shortcut}
            </span>
          )
        )}
        {reasonId && !showReason && (
          <span id={reasonId} className="sr-only">
            {item.disabledReason}
          </span>
        )}
      </button>
      {item.action && (
        <button
          type="button"
          onClick={handleActionClick(item.action)}
          disabled={item.disabled}
          className={cn(
            'flex-shrink-0 w-5 h-5 mr-2 flex items-center justify-center rounded transition-colors text-foreground-secondary focus:outline-none focus:shadow-[inset_0_0_0_2px_var(--color-primary)]',
            !item.disabled && 'hover:bg-hover hover:text-foreground'
          )}
          title={item.action.label || 'Action'}
          aria-label={item.action.label || 'Action'}
          tabIndex={-1}
        >
          {item.action.icon}
        </button>
      )}
      {hasSubmenu && submenu}
    </div>
  );
}
