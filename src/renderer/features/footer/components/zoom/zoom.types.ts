/**
 * The zoom control's view contract.
 *
 * Which side supplies each field is not visible from the type — the two refs are the
 * bridge's (DOM), everything else is `zoomController`'s. Same split as
 * `ThemeSelectorController`, minus its `menuPos`: this popover is positioned by CSS
 * against its own wrapper (`absolute bottom-full right-0`, the `CurrentOperations` shape)
 * rather than portalled to `document.body`, so there is nothing to measure.
 */
import type { ElementRef } from '@renderer/platform/viewTypes';

export interface ZoomController {
  /* State */
  /**
   * The raw level — `1.25`, not `'125%'`. The view formats it with `formatZoom`, which it
   * already imports for the preset labels; a second `percent: string` field would be a
   * duplicate of this one that always moves with it, and a duplicate live value makes the
   * bridge's subscription untestable (drop either and the other still repaints the view).
   */
  level: number;
  /** At 100%. Gates the popover's Reset row — there is nothing to reset to. */
  isDefault: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  /** Formatted chord for `view.zoomReset`, or `''` when the user has unbound it. */
  resetShortcut: string;
  wheelHint: string;

  isOpen: boolean;

  /* Refs */
  buttonRef: ElementRef<HTMLButtonElement | null>;
  menuRef: ElementRef<HTMLDivElement | null>;

  /* Handlers */
  toggleMenu: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  onSelectLevel: (level: number) => void;
}
