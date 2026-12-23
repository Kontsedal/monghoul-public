/**
 * Unwraps `exportResultDropdownController`'s signals into the plain-value
 * `ExportResultDropdownController`, pushes the props in, and owns the DOM concerns:
 *
 * - `isOpen` and `menuPos`: the menu opens below the trigger, and a layout effect moves it above
 *   when the window has no room below (`placeExportMenu`). A resize places it again.
 * - `triggerRef` and `menuRef` (the portaled node), read by the outside-click listener.
 * - The outside-click and key listeners on the document, as `Menu`'s are, because the menu's
 *   container is not a control. Escape closes it, and so does Tab past either end.
 *
 * The controller closes the menu at export start through the `requestClose` command push. Without
 * that push the menu re-opens after a loaded export, because `isExporting` drops while `isOpen` is
 * still true.
 *
 * `ExportResultDropdownView` is memoised and gets one controller object, so every value must be in
 * the `useMemo` array; `exportResultDropdown.bridge.client.test.tsx` fails when one is dropped. Four move
 * alone: `isOpen` on close, the export triple on settle, `scope` on a scope click, and
 * `canExportAll` on a `tabId` or `tabCode` push. The value pushes are layout effects because they
 * feed render-time gates.
 */
import { useValue } from '@kontsedal/olas-react';
import type { ExportResultDropdownApi } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.controller';
import { placeExportMenu } from '@renderer/results/components/exportResultDropdown/exportResultDropdown.helpers';
import type {
  ExportFormat,
  ExportMenuPlacement,
  ExportResultDropdownController,
  ExportResultDropdownProps,
  ExportScope,
  ExportTarget
} from '@renderer/results/components/exportResultDropdown/exportResultDropdown.types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export function useExportResultDropdownBridge(
  api: ExportResultDropdownApi,
  props: ExportResultDropdownProps
): ExportResultDropdownController {
  const {
    data,
    documentCount,
    disabled = false,
    tabTitle,
    tabId,
    tabCode,
    hasMore = false,
    resultIsIterable = true,
    resultOperationId = null,
    sqlSource
  } = props;

  const [isOpen, setIsOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<ExportMenuPlacement>({ top: 0, right: 0, maxHeight: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Layout effects, because the pushes feed render-time gates.
  useLayoutEffect(() => {
    api.setData(data);
  }, [api, data]);
  useLayoutEffect(() => {
    api.setDocumentCount(documentCount);
  }, [api, documentCount]);
  useLayoutEffect(() => {
    api.setDisabled(disabled);
  }, [api, disabled]);
  useLayoutEffect(() => {
    api.setTabTitle(tabTitle);
  }, [api, tabTitle]);
  useLayoutEffect(() => {
    api.setTabId(tabId);
  }, [api, tabId]);
  useLayoutEffect(() => {
    api.setTabCode(tabCode);
  }, [api, tabCode]);
  useLayoutEffect(() => {
    api.setHasMore(hasMore);
  }, [api, hasMore]);
  useLayoutEffect(() => {
    api.setResultIsIterable(resultIsIterable);
  }, [api, resultIsIterable]);
  useLayoutEffect(() => {
    api.setResultOperationId(resultOperationId);
  }, [api, resultOperationId]);
  // A SQL result: one object a render, so the push keys on its one field.
  const sqlHasCut = sqlSource?.hasCut;
  const sqlBytes = sqlSource?.bytes ?? 0;
  // Whether All rows can run, and whether the result was capped.
  const sqlCapped = sqlSource?.exportAll?.capped;
  // A Redis console's reply: its route, formats, noun and cut, as plain values.
  const sqlEngine = sqlSource?.engine;
  const sqlFormats = sqlSource?.formats?.join(',');
  const sqlWindow = sqlSource?.window === true;
  const unitOne = sqlSource?.unit?.one;
  const unitMany = sqlSource?.unit?.many;
  const sqlPartial = sqlSource?.partial === true;
  const sqlKept = sqlSource?.kept;
  useLayoutEffect(() => {
    api.setSqlSource(
      sqlHasCut === undefined
        ? undefined
        : {
            hasCut: sqlHasCut,
            bytes: sqlBytes,
            ...(sqlCapped === undefined ? {} : { exportAll: { capped: sqlCapped } }),
            ...(sqlEngine === undefined ? {} : { engine: sqlEngine }),
            ...(sqlFormats === undefined
              ? {}
              : { formats: sqlFormats.split(',') as ExportFormat[] }),
            ...(unitOne === undefined || unitMany === undefined
              ? {}
              : { unit: { one: unitOne, many: unitMany } }),
            ...(sqlPartial ? { partial: true } : {}),
            ...(sqlKept === undefined ? {} : { kept: sqlKept }),
            // The scope hint names the window as the label does.
            ...(sqlWindow ? { window: true as const } : {})
          }
    );
  }, [
    api,
    sqlHasCut,
    sqlBytes,
    sqlCapped,
    sqlEngine,
    sqlFormats,
    unitOne,
    unitMany,
    sqlPartial,
    sqlKept,
    sqlWindow
  ]);

  // Passive: the command is handler-only.
  const requestClose = useCallback(() => setIsOpen(false), []);
  useEffect(() => {
    api.setRequestClose(requestClose);
  }, [api, requestClose]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        triggerRef.current?.contains(event.target as Node) ||
        menuRef.current?.contains(event.target as Node)
      )
        return;
      setIsOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Stopped at the document, so the key does not go on to the window. The window-fullscreen
        // result listens there for Escape, and would leave fullscreen with the menu.
        event.stopPropagation();
        setIsOpen(false);
        return;
      }
      // Tab past either end leaves the menu. It is portaled to the end of the body, so the page's
      // next stop has nothing to do with it; the view gives the focus back to the trigger instead.
      if (event.key !== 'Tab' || !menuRef.current) return;
      const stops = tabStops(menuRef.current);
      const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (edge !== undefined && document.activeElement === edge) {
        event.preventDefault();
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const onOpen = useCallback((triggerRect: DOMRect) => {
    // Below the trigger first: the menu has no height to measure until it renders.
    setMenuPos(placeExportMenu(triggerRect, 0, viewportSize()));
    setIsOpen(true);
  }, []);

  // The menu is rendered now, so it has a height. `menuRef` is the portaled node, attached in the
  // same commit before this effect runs, so the menu moves before the browser paints it. A resize
  // moves the trigger, so it places the menu again. A scope change does not: the menu keeps its
  // side while it is open, and does not jump away from the toggle the pointer is on.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const next = placeExportMenu(
        trigger.getBoundingClientRect(),
        fullHeight(menu),
        viewportSize()
      );
      // The same place keeps the same object, so the usual case (room below) re-renders nothing.
      setMenuPos((prev) => (samePlacement(prev, next) ? prev : next));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [isOpen]);

  const onClose = useCallback(() => {
    setIsOpen(false);
  }, []);

  // The button is on screen while this bridge is mounted: the result menus and Ctrl+K may open
  // the menu. Layout, so a menu row drawn in the same commit reads it.
  useLayoutEffect(() => {
    api.setShown(true);
    return () => api.setShown(false);
  }, [api]);

  // A request from a result menu or Ctrl+K opens the menu at its button. The count starts at the
  // value the bridge mounted with, so a remount opens nothing.
  const openRequests = useValue(api.openRequests);
  const seenRequests = useRef(openRequests);
  useEffect(() => {
    if (openRequests === seenRequests.current) return;
    seenRequests.current = openRequests;
    const trigger = triggerRef.current;
    if (trigger) onOpen(trigger.getBoundingClientRect());
  }, [openRequests, onOpen]);

  const registerTriggerRef = useCallback((el: HTMLButtonElement | null) => {
    triggerRef.current = el;
  }, []);

  const registerMenuRef = useCallback((el: HTMLDivElement | null) => {
    menuRef.current = el;
  }, []);

  const isExporting = useValue(api.isExporting);
  const exportingFormat = useValue(api.exportingFormat);
  const exportingScope = useValue(api.exportingScope);
  const currentDocumentCount = useValue(api.documentCount);
  const currentHasMore = useValue(api.hasMore);
  const isDisabled = useValue(api.isDisabled);
  const canExportAll = useValue(api.canExportAll);
  const allTooltip = useValue(api.allTooltip);
  const scope = useValue(api.scope);
  const scopeHint = useValue(api.scopeHint);

  return useMemo<ExportResultDropdownController>(
    () => ({
      isOpen,
      menuPos,
      onOpen,
      onClose,

      isExporting,
      exportingFormat,
      exportingScope,
      scope,
      onScopeChange: (next: ExportScope) => api.onScopeChange(next),
      onExport: (target: ExportTarget) => {
        void api.onExport(target);
      },

      isDisabled,
      documentCount: currentDocumentCount,
      hasMore: currentHasMore,
      canExportAll,
      allTooltip,
      scopeHint,
      isSql: sqlHasCut !== undefined,
      loadedLabel: sqlWindow ? 'This window' : 'Loaded',
      isRedis: sqlEngine === 'redis',
      formats: sqlFormats === undefined ? null : (sqlFormats.split(',') as ExportFormat[]),

      registerTriggerRef,
      registerMenuRef
    }),
    [
      api,
      isOpen,
      menuPos,
      onOpen,
      onClose,
      isExporting,
      exportingFormat,
      exportingScope,
      scope,
      scopeHint,
      sqlHasCut,
      sqlEngine,
      sqlFormats,
      sqlWindow,
      isDisabled,
      currentDocumentCount,
      currentHasMore,
      canExportAll,
      allTooltip,
      registerTriggerRef,
      registerMenuRef
    ]
  );
}

/** The menu's tab stops, in order. Only the checked radio of a radio group is one. */
function tabStops(menu: HTMLElement): HTMLElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input[type="radio"]:checked:not([disabled])'
    )
  );
}

function viewportSize(): { width: number; height: number } {
  return { width: window.innerWidth, height: window.innerHeight };
}

/** The height the menu wants: its content, which `scrollHeight` counts past a cap, and its border. */
function fullHeight(menu: HTMLElement): number {
  return menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
}

function samePlacement(a: ExportMenuPlacement, b: ExportMenuPlacement): boolean {
  return (
    a.right === b.right &&
    a.maxHeight === b.maxHeight &&
    ('top' in a ? a.top : undefined) === ('top' in b ? b.top : undefined) &&
    ('bottom' in a ? a.bottom : undefined) === ('bottom' in b ? b.bottom : undefined)
  );
}
