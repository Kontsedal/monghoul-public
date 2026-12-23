import { type DrawerId, useDrawer } from '@renderer/contexts/drawerContext';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { memo, type ReactNode } from 'react';
import { DrawerHeader } from './drawerHeader';

/** A drawer's default width. A user can drag it wider or narrower. */
export const DRAWER_WIDTH_PX = 380;

/**
 * The width below which a drawer shows a summary instead of its contents. A drawer is `min(its
 * width, 33vw)`, so a 320px window gives it 105px, too little for its labels, buttons and colour
 * rows. 200px is the theme editor's number (a swatch, a seven-character hex field and its token
 * name). Three panels share it, per `decisions/no-width-may-break-the-content.md`.
 */
export const DRAWER_TOO_NARROW_PX = 200;

/**
 * The width rule lives in `.app-drawer` (`assets/main.css`), which needs a media query and so
 * cannot be an inline style. A drawer passes its own default in through this variable.
 *
 * Exported because `themeEditorPanel` is a second copy of this shell and must agree with it.
 */
export const drawerWidthVar = (width: number): React.CSSProperties =>
  ({ '--drawer-width': `${width}px` }) as React.CSSProperties;

export interface DrawerProps {
  /** Which drawer slot this is — only renders while it matches the active drawer. */
  id: DrawerId;
  title: ReactNode;
  children: ReactNode;
  /** Optional content left of the title (e.g. a back button). */
  leading?: ReactNode;
  /** Optional actions right of the title, before the close button. */
  headerActions?: ReactNode;
  /** Panel width in px. */
  width?: number;
  /** Override close behavior (defaults to closing the active drawer). */
  onClose?: () => void;
  ariaLabel?: string;
  /**
   * What to show instead of `children` below {@link DRAWER_TOO_NARROW_PX}.
   *
   * One line saying what the drawer holds, so the panel still reports its state at a width its
   * controls cannot be operated at. A drawer that passes nothing gets a bare instruction, which
   * is honest but says less than it could.
   */
  narrowSummary?: ReactNode;
}

/**
 * Reusable docked side-drawer shell. Anchors to the right edge as a flex
 * sibling and PUSHES the layout, mirroring the theme editor panel: the
 * workspace narrows and nothing is covered, which is what the theme editor
 * needs from it. No backdrop, because a drawer is not modal. Reads
 * {@link useDrawer} directly so callers don't thread open-state — a sanctioned
 * shared-component context read (cf. FeatureGate).
 */
export const Drawer = memo(function Drawer({
  id,
  title,
  children,
  leading,
  headerActions,
  width = DRAWER_WIDTH_PX,
  onClose,
  ariaLabel,
  narrowSummary
}: DrawerProps): React.JSX.Element | null {
  const { isOpen, closeDrawer } = useDrawer();
  // Before the early return, because a hook cannot be conditional. `width` is 0 until the first
  // measurement lands, and 0 must not read as narrow or every drawer would open into its summary.
  const { width: measured, containerRef } = useContainerWidth();
  const tooNarrow = measured > 0 && measured < DRAWER_TOO_NARROW_PX;

  if (!isOpen(id)) return null;

  const handleClose = onClose ?? (() => closeDrawer(id));
  const label = ariaLabel ?? (typeof title === 'string' ? title : undefined);

  return (
    // A <section> with an accessible name IS role="region"; spelling the role on a div made
    // `useSemanticElements` right about it.
    <section
      ref={containerRef}
      aria-label={label}
      className="app-drawer h-full flex flex-col border-l"
      style={{
        ...drawerWidthVar(width),
        backgroundColor: 'var(--color-background)',
        borderColor: 'var(--color-border)'
      }}
    >
      {/*
        The header stays at every width: the title says which drawer this is and the close button
        is the one control that still has to work when nothing else fits.

        Its ACTIONS do not: a badge reading "2 assistants connected" cannot fit beside a title and
        a close button in 105px. An action is a control, and this is the width at which controls
        stop being operable; what the badge SAYS belongs in the summary line below.
      */}
      <DrawerHeader
        title={title}
        leading={leading}
        actions={tooNarrow ? undefined : headerActions}
        onClose={handleClose}
      />
      {tooNarrow ? (
        <div className="flex-1 overflow-hidden px-3 py-3" data-testid="drawer-narrow-summary">
          {narrowSummary ?? (
            <p className="text-11 leading-snug text-foreground-secondary">
              Widen this panel to use it.
            </p>
          )}
        </div>
      ) : (
        children
      )}
    </section>
  );
});
