import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import {
  buildMenuSections,
  createMenuItem,
  createMenuSection
} from '@renderer/components/menu/utils';
import { useTabDrag } from '@renderer/contexts/tabDragContext';
import { operationsMap } from '@renderer/data/operationsFeed';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import type { OperationKind } from '@shared/operations';
import type { TabStripItem } from '@shared/types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdDescription as MarkdownIcon, MdCode as QueryIcon } from 'react-icons/md';
import { useTabActions } from './useTabActions';
import { useTabContextMenu } from './useTabContextMenu';

/**
 * The operation kinds that make their tab busy in the strip. A query tab's own runs already arrive
 * as events, and the schema banner's analyses name a query tab too, so a spinner for those would
 * say a query is running when it is not.
 */
const TAB_WORK_KINDS: ReadonlySet<OperationKind> = new Set(['databaseMap']);

export interface TabPanelProps {
  panelId: string;
  /**
   * Identity-only strip entries (`TabMeta & { id }`). Tab bodies (code,
   * result, dbName, …) are NOT here — each tab view reads its own via `tabGetQuery`.
   */
  tabs: TabStripItem[];
  activeTabId?: string;
  useExternalDnd?: boolean;
  isActivePanel?: boolean;
  showTrafficLightInset?: boolean;
}

export function useTabPanelController(props: TabPanelProps) {
  // The owned workspace structure: `multiPanel` and the rename-panel current name read off it.
  const shell = useValue(useRoot<AppApi>().shell);
  const {
    panelId,
    tabs,
    activeTabId,
    useExternalDnd = false,
    isActivePanel = false,
    showTrafficLightInset = false
  } = props;

  const { openModal } = useModals();

  const { draggedTab, overPanelId, insertion, splitIntent } = useTabDrag();
  /**
   * The edge band this panel's drop has committed to, or null.
   *
   * Deliberately NOT gated on `isDraggedOver`, which only fires for a tab arriving from another
   * panel. Splitting your own panel by dragging one of its tabs to an edge is the case the feature
   * exists for — a workspace becomes two panels because it was one.
   */
  const splitEdge = splitIntent?.panelId === panelId ? splitIntent.edge : null;
  /**
   * Where the caret goes in THIS panel's strip, or null when the drop is not aimed at it.
   *
   * Set for a tab arriving from another panel AND for a reorder within this one — the two gestures
   * are meant to look identical, so the caret is the single answer to "where will this land"
   * rather than something only cross-panel drags get.
   */
  const dropInsertIndex = insertion?.panelId === panelId ? insertion.index : null;
  /** A tab from another panel is being held over this one — anywhere in it, strip included. */
  const isDraggedOver = overPanelId === panelId && draggedTab?.sourcePanelId !== panelId;
  /**
   * Whether the drop overlay should NAME the outcome, rather than just marking the panel.
   *
   * The highlight and the caret answer different questions and both are worth showing: the
   * highlight says *which panel* receives the tab, the caret says *which slot*. The label is the
   * part that cannot coexist — "Move tab here" describes an append, which is what a drop on the
   * panel body does and precisely what a drop on the strip does not. So the panel keeps its
   * highlight over the strip and drops the sentence.
   */
  const showDropLabel = dropInsertIndex === null;

  // The strip's spinner reads the window's Run action: each tab's live run by operation, from this
  // window's submissions and the `tab:execute-start` and `tab:execute-complete` events (the Cluster
  // Monitor's too, with no operation ID). A completion ends only the run it names, so a superseded
  // run's late answer keeps the newer spinner; a missed completion leaves one until the next event.
  //
  // A Database Map scan comes from the operations feed instead: `tabCollection.ts` suspends
  // inactive tabs, which would stop a spinner fed by the map controller's effects while the scan
  // still runs.
  const running = useValue(useRoot<AppApi>().runs().running);
  // The tabs whose save failed, with the reason. The strip marks each one Not saved.
  const unsavedTabs = useValue(useRoot<AppApi>().unsavedTabs());
  const operations = useValue(operationsMap);
  const executingTabIds = useMemo(() => {
    const out = new Set<string>(running.keys());
    for (const { info } of operations.values()) {
      if (info.status !== 'running' || !info.tabId || !TAB_WORK_KINDS.has(info.kind)) continue;
      out.add(info.tabId);
    }
    return out;
  }, [operations, running]);

  const actions = useTabActions(panelId);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameCancelledRef = useRef(false);

  useEffect(() => {
    if (actions.renamingTabId && renameInputRef.current) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [actions.renamingTabId]);

  const multiPanel = Object.keys(shell?.panels ?? {}).length > 1;

  const handleRenamePanel = useCallback(() => {
    const currentName = shell?.panels[panelId]?.name;
    // The id is the registry key, not a per-panel id: only the TOP modal renders, so a per-panel
    // id would not buy a second simultaneous rename dialog.
    openModal('rename-panel', { panelId, currentName });
  }, [panelId, shell, openModal]);

  const {
    contextMenuAnchor,
    handleContextMenu,
    handleContextMenuClose,
    contextMenuSections,
    getConnection
  } = useTabContextMenu({
    panelId,
    tabs,
    actions,
    onRenamePanel: handleRenamePanel
  });

  const { executeCommand } = useKeybindings();
  const [addMenuAnchor, setAddMenuAnchor] = useState<HTMLElement | null>(null);

  const handleAddMenuClick = useCallback((e: React.MouseEvent<HTMLElement>) => {
    setAddMenuAnchor((prev) => (prev ? null : e.currentTarget));
  }, []);

  const handleAddMenuClose = useCallback(() => {
    setAddMenuAnchor(null);
  }, []);

  const addMenuSections = useMemo(() => {
    const items: ReturnType<typeof createMenuItem>[] = [];
    items.push(
      createMenuItem('tab-add-query', 'New Query Tab', {
        icon: <QueryIcon size={16} />,
        onClick: () => {
          handleAddMenuClose();
          // A query tab requires a connection + database, so there is no "blank"
          // one to create here — open Global Search to pick a collection (the
          // same flow as ⌘K / double-clicking a collection in the sidebar).
          executeCommand('app.toggleCommandPalette');
        }
      })
    );
    items.push(
      createMenuItem('tab-add-markdown', 'New Markdown Tab', {
        icon: <MarkdownIcon size={16} />,
        onClick: () => {
          actions.addMarkdownTab(panelId);
          handleAddMenuClose();
        }
      })
    );
    return buildMenuSections([createMenuSection('add-tab', items)]);
  }, [actions, panelId, handleAddMenuClose, executeCommand]);

  const [localActiveTabId, setLocalActiveTabId] = useState<string | undefined>(activeTabId);

  useEffect(() => {
    setLocalActiveTabId(activeTabId);
  }, [activeTabId]);

  const activeTab = useMemo(
    () => tabs.find((tab) => tab.id === localActiveTabId) || tabs[0],
    [tabs, localActiveTabId]
  );

  const stableContentTabs = useMemo(
    () => [...tabs].sort((a, b) => a.id.localeCompare(b.id)),
    [tabs]
  );

  const handleTabChange = useCallback(
    (e: React.SyntheticEvent, value: string) => {
      if (actions.renamingTabId) return;
      setLocalActiveTabId(value);
      actions.handleChange(e, value);
    },
    [actions]
  );

  return {
    panelId,
    useExternalDnd,
    isActivePanel,
    showTrafficLightInset,
    multiPanel,
    isDraggedOver,
    dropInsertIndex,
    showDropLabel,
    splitEdge,

    tabs,
    activeTab,
    localActiveTabId,
    stableContentTabs,
    executingTabIds,
    unsavedTabs,
    handleTabChange,
    handleReorder: actions.handleReorder,

    // Actions (passed to view for building tab items)
    actions,
    renameInputRef,
    renameCancelledRef,
    getConnection,

    // Context menu
    contextMenuAnchor,
    contextMenuSections,
    handleContextMenu,
    handleContextMenuClose,

    // Add menu
    addMenuAnchor,
    addMenuSections,
    handleAddMenuClick,
    handleAddMenuClose
  };
}
