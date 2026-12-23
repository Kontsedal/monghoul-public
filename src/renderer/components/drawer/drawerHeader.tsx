import { memo, type ReactNode } from 'react';
import { MdClose } from 'react-icons/md';

/**
 * The header band every docked right-hand panel wears, shared by `Drawer` and the theme editor so
 * the two cannot drift. It must line up with the tab strip beside it, so it mirrors the strip's
 * structure (an outer border around a fixed inner row) with a declared height of 30px. The number
 * is measured, because the children vary; if it looks off, measure the strip in the running app.
 * Icons are 16px.
 */
export const DRAWER_HEADER_ICON_SIZE = 16;

export interface DrawerHeaderProps {
  title: ReactNode;
  /** Left of the title — a back button, typically. */
  leading?: ReactNode;
  /** Right of the title, before the close button. */
  actions?: ReactNode;
  onClose: () => void;
  /**
   * The close button's accessible name. Defaults to "Close", which is enough inside a `<section>`
   * that already carries the panel's name — but a caller with a more specific one keeps it rather
   * than losing it to the shared band.
   */
  closeLabel?: string;
}

export const DrawerHeader = memo(function DrawerHeader({
  title,
  leading,
  actions,
  onClose,
  closeLabel = 'Close'
}: DrawerHeaderProps): React.JSX.Element {
  return (
    <div
      className="border-b flex-shrink-0"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      <div className="h-[30px] flex items-center gap-2 px-3">
        {leading}
        <span
          className="text-sm font-semibold flex-1 truncate"
          style={{ color: 'var(--color-foreground)' }}
        >
          {title}
        </span>
        {actions}
        <button
          type="button"
          data-testid="drawer-close-btn"
          onClick={onClose}
          className="p-1 rounded transition-colors text-foreground-tertiary hover:bg-hover"
          title={closeLabel}
          aria-label={closeLabel}
        >
          <MdClose size={DRAWER_HEADER_ICON_SIZE} />
        </button>
      </div>
    </div>
  );
});
