import { memo } from 'react';
import { MdDescription, MdKeyboard, MdSmartToy } from 'react-icons/md';
import { AppInfoView } from './components/appInfo/appInfo.view';
import { CurrentOperationsView } from './components/currentOperations/currentOperations.view';
import { ThemeSelector } from './components/themeSelector';
import { ZoomControl } from './components/zoom';
import type { FooterController } from './footer.view.types';

/**
 * The pill's tooltip, in the order the states matter: something is waiting for you, someone is
 * connected, or the surface is just there.
 *
 * The pill says `AI`, not `MCP`. What a user has here is an assistant with access to their
 * databases; the protocol carrying it is an implementation detail, and naming a status-bar
 * control after the transport asks them to learn an acronym before they can tell whether
 * anything is happening. The term survives where it is needed — the settings modal's subtitle,
 * its connection snippets, and this tooltip's connected state.
 */
function mcpPillTitle(controller: FooterController): string {
  if (controller.mcpPendingCount > 0) {
    return `AI access — ${controller.mcpPendingCount} waiting for your approval`;
  }
  if (controller.mcpSessionCount > 0) {
    const assistants = controller.mcpSessionCount === 1 ? 'assistant' : 'assistants';
    return `AI access on — ${controller.mcpSessionCount} ${assistants} connected over MCP`;
  }
  // Off, the pill opens the SETTINGS modal rather than the drawer, so the tooltip has to promise
  // that and not the panel — a status-bar control whose label does not match where it goes is how
  // a user learns to stop trusting the status bar.
  if (!controller.mcpEnabled) return 'AI access is off — click to set it up';
  if (controller.mcpFailed) return 'AI access could not start — click for the reason and Retry';
  return 'AI access on — nothing connected yet';
}

/**
 * The status bar's type scale: five steps, shared by the bar and its three popovers, all from the
 * house `text-9` to `text-13` utilities (`assets/main.css`), not Tailwind's `text-xs` and
 * `text-sm`, whose half-step difference reads as a rendering bug.
 *
 * | Step | Where |
 * |---|---|
 * | `text-13 font-semibold` | the zoom popover's readout |
 * | `text-11 font-medium` | every button label in the bar, and every row title in a popover |
 * | `text-11` | a list item you pick from: a theme name, a zoom preset |
 * | `text-10 font-mono` | micro-labels, per-row meta, shortcut chips (see guides/ui-guide.md) |
 * | `text-9 font-bold` | the chips: the pending count, an operation's verdict |
 *
 * De-emphasis in the bar is colour, not size: `AppInfoView` is the quietest item at
 * `--color-foreground-tertiary` but still `text-11`.
 */
export const FooterView = memo(function FooterView({
  controller
}: {
  controller: FooterController;
}) {
  const { footerVisible } = controller;

  // A `<footer>` rather than a `div`: it is the app's status bar, a landmark for screen readers.
  // Display-identical, since both are block-level and the classes drive the layout.
  return (
    <footer
      className="relative border-t px-3 py-1 min-h-6"
      style={{
        backgroundColor: 'var(--color-background-tertiary)',
        borderColor: 'var(--color-border)'
      }}
    >
      <div className="flex items-center justify-between gap-2">
        {/* Left side */}
        <div className="flex items-center gap-2 shrink min-w-0">
          <AppInfoView controller={controller.appInfo} />
        </div>

        {/* Right side. NOT `shrink-0`: with three operations running it could not give way and
            pushed the document wider than the viewport. */}
        <div className="flex items-center gap-1 min-w-0">
          {footerVisible.currentOperations && (
            <CurrentOperationsView controller={controller.currentOperations} />
          )}

          {controller.showProgressDivider && (
            <div
              className="w-px h-3.5 mx-1 hidden md:block"
              style={{ backgroundColor: 'var(--color-border)' }}
            />
          )}

          {(footerVisible.hotkeys || footerVisible.themeSelector || footerVisible.zoom) && (
            /* `md`, not `sm`. This group is Hotkeys, the theme name and the zoom control, about
               210px of labels. At `sm` (640px) it does not fit and pushes the document wider
               than the viewport; the whole bar needs ~794px with this group visible, so it
               appears from `md` (768) up. */
            <div className="hidden md:flex items-center gap-1">
              {footerVisible.hotkeys && (
                <button
                  type="button"
                  onClick={controller.onOpenHotkeys}
                  className="footer-btn"
                  title="View keyboard shortcuts"
                >
                  <MdKeyboard size={14} style={{ color: 'inherit' }} />
                  <span className="text-11 font-medium" style={{ color: 'inherit' }}>
                    Hotkeys
                  </span>
                </button>
              )}
              {footerVisible.themeSelector && <ThemeSelector />}
              {footerVisible.zoom && <ZoomControl />}
            </div>
          )}

          {footerVisible.logs && (
            <button
              type="button"
              onClick={controller.onOpenLogs}
              className="footer-btn"
              title="View operation logs"
              data-testid="footer-logs-btn"
            >
              <MdDescription size={14} style={{ color: 'inherit' }} />
              <span className="text-11 font-medium hidden sm:inline" style={{ color: 'inherit' }}>
                Logs
              </span>
            </button>
          )}

          {/* No debloater entry for the approval cards, the drawer or the review banner, and
              that is deliberate: hiding an approval surface strands calls an AI client is
              actively blocked on, with nothing on screen to say so. The lever for "stop asking
              me" is the Permissions policy in the MCP settings, which answers the client
              instead of hiding the question. `footer.mcp` below hides only this pill. */}
          {footerVisible.mcp && (
            <button
              type="button"
              data-testid="footer-mcp-btn"
              onClick={controller.onOpenMCP}
              className={`footer-btn ${controller.mcpEnabled && !controller.mcpFailed ? 'footer-btn--active' : ''}`}
              title={mcpPillTitle(controller)}
            >
              <MdSmartToy size={14} style={{ color: 'inherit' }} />
              <span className="text-11 font-medium hidden sm:inline" style={{ color: 'inherit' }}>
                AI
              </span>
              {/* The hierarchy: a count outranks a dot. Something waiting for an answer is a
                  different kind of state from something worth a look, so the two never show
                  together — and the count does NOT clear on open, because opening the drawer
                  is not deciding. */}
              {controller.mcpFailed ? (
                <span
                  className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: 'var(--color-error)' }}
                  role="img"
                  aria-label="AI access could not start"
                  data-testid="footer-mcp-failed"
                />
              ) : controller.mcpPendingCount > 0 ? (
                <span
                  className="min-w-[14px] px-1 rounded-full text-9 font-bold leading-[14px] text-center flex-shrink-0 will-change-transform"
                  /* `will-change-transform` gives the badge its own layer, so the circle and the
                     digit snap to one pixel grid. Without it the circle snaps to whole pixels but
                     the digit is drawn at the badge's fractional position, which the widths of the
                     pills to its right decide. At 130% zoom that put the "1" a device pixel right
                     of centre. */
                  style={{
                    backgroundColor: controller.mcpPendingDestructive
                      ? 'var(--color-error)'
                      : 'var(--color-warning)',
                    color: 'var(--color-action-text)'
                  }}
                  /* `role="img"`, NOT `role="status"`: the corner's own polite announcer
                     already reads each arrival out, and a live region on the count announces
                     the same event a second time as a bare number. The label still has to hang
                     on a role that supports one — a bare span is `generic`, which does not —
                     and `img` is the non-live role for "a graphic with a text alternative". */
                  role="img"
                  aria-label={
                    controller.mcpPendingCount === 1
                      ? '1 approval waiting'
                      : `${controller.mcpPendingCount} approvals waiting`
                  }
                  data-testid="footer-mcp-pending"
                >
                  {controller.mcpPendingCount}
                </span>
              ) : (
                controller.mcpHasUnread && (
                  <span
                    className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                    style={{ backgroundColor: 'var(--color-info)' }}
                    role="status"
                    aria-label="New activity"
                  />
                )
              )}
            </button>
          )}
        </div>
      </div>
    </footer>
  );
});
