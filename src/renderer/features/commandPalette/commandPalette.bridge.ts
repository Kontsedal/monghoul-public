/**
 * Unwraps `commandPaletteController`'s signals into the plain-value controller and owns the React
 * parts: `onNavigate` and `onClose` are pushed as commands (their identities change while open, and
 * `useSession` reads props once), and `isOpen` comes from the `open` prop for the view's `if
 * (!isOpen) return null`. Every read is controller-owned. `api` is the memo's only non-value
 * dependency.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { commandPaletteController } from '@renderer/features/commandPalette/commandPalette.controller';
import type {
  CommandPaletteController,
  PaletteActionId
} from '@renderer/features/commandPalette/commandPalette.types';
import { useEffect, useMemo } from 'react';

type Api = CtrlApi<typeof commandPaletteController>;

export interface CommandPaletteBridgeProps {
  isOpen: boolean;
  onClose: () => void;
}

export function useCommandPaletteBridge(
  api: Api,
  { isOpen, onClose }: CommandPaletteBridgeProps
): CommandPaletteController {
  // The close callback, re-pushed whenever the window re-creates it, which is what keeps `close()` from
  // calling a stale one.
  useEffect(() => {
    api.onCloseCommand.set(onClose);
  }, [api, onClose]);

  const search = useValue(api.search);
  const prefix = useValue(api.prefix);
  const mode = useValue(api.mode);
  const grouped = useValue(api.grouped);
  const recents = useValue(api.recents);
  const counts = useValue(api.counts);
  const availableCategories = useValue(api.availableCategories);
  const activeCategory = useValue(api.activeCategory);
  const matchedCount = useValue(api.matchedCount);
  const visibleCount = useValue(api.visibleCount);
  const hasResults = useValue(api.hasResults);
  const isCapped = useValue(api.isCapped);
  const groupOrder = useValue(api.groupOrder);
  const selectedId = useValue(api.selectedId);
  const connectionFilter = useValue(api.connectionFilter);
  const connectionChoices = useValue(api.connectionChoices);
  const currentConnectionId = useValue(api.currentConnectionId);
  const typeFilter = useValue(api.typeFilter);
  const typeChoices = useValue(api.typeChoices);
  const typeChord = useValue(api.typeChord);
  const coverageNote = useValue(api.coverageNote);
  const emptyNote = useValue(api.emptyNote);
  const noteChord = useValue(api.noteChord);
  const selectionLost = useValue(api.selectionLost);
  const preview = useValue(api.preview);
  const actions = useValue(api.actions);
  const isPreviewOpen = useValue(api.isPreviewOpen);
  const previewChord = useValue(api.previewChord);

  return useMemo(
    () => ({
      isOpen,
      search,
      setSearch: (value: string) => api.setSearch(value),
      prefix,
      mode,
      grouped,
      recents,
      counts,
      availableCategories,
      activeCategory,
      toggleCategory: (type) => api.toggleCategory(type),
      cycleCategory: (direction) => api.cycleCategory(direction),
      connectionFilter,
      setConnectionFilter: (connectionId: string | null) => api.setConnectionFilter(connectionId),
      connectionChoices,
      currentConnectionId,
      typeFilter,
      setTypeFilter: (type) => api.setTypeFilter(type),
      typeChoices,
      cycleTypeFilter: () => api.cycleTypeFilter(),
      typeChord,
      coverageNote,
      emptyNote,
      openCatalog: (connectionId: string) => api.openCatalog(connectionId),
      retryIndex: () => api.retryIndex(),
      runNoteAction: () => api.runNoteAction(),
      noteChord,
      matchedCount,
      visibleCount,
      hasResults,
      isCapped,
      handleClose: () => api.close(),
      handleSelect: (resultId: string) => api.select(resultId),
      groupOrder,
      groupLabels: api.groupLabels,
      selectedId,
      selectionLost,
      setSelected: (resultId: string) => api.setSelected(resultId),
      preview,
      actions,
      runAction: (actionId: PaletteActionId) => api.runAction(actionId),
      isPreviewOpen,
      togglePreview: () => api.togglePreview(),
      previewChord
    }),
    [
      api,
      isOpen,
      search,
      prefix,
      mode,
      grouped,
      recents,
      counts,
      availableCategories,
      activeCategory,
      connectionFilter,
      connectionChoices,
      currentConnectionId,
      typeFilter,
      typeChoices,
      typeChord,
      coverageNote,
      emptyNote,
      noteChord,
      matchedCount,
      visibleCount,
      hasResults,
      isCapped,
      groupOrder,
      selectedId,
      selectionLost,
      preview,
      actions,
      isPreviewOpen,
      previewChord
    ]
  );
}
