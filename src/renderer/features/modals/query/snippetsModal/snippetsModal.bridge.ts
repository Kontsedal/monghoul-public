/**
 * Unwraps `snippetsModalController`'s signals into the plain-value controller the view expects, and
 * owns the one thing React should. The controller subscribes `snippets.getAll` itself, so the list
 * and its `isLoading` are read off it rather than pushed in.
 *
 * The splitter is view state, not controller state: a DOM ref cannot live in a controller, and a
 * drag percentage has no business there either. It is created here and passed straight through
 * under the `split` key the view reads.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { snippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.controller';
import type { SnippetsModalController } from '@renderer/features/modals/query/snippetsModal/snippetsModal.types';
import { useCallback, useMemo, useRef, useState } from 'react';

type Api = CtrlApi<typeof snippetsModalController>;

/** Percentage of the modal width given to the snippet list. */
const DEFAULT_SPLIT_PERCENT = 35;

export function useSnippetsModalBridge(api: Api): SnippetsModalController {
  const snippets = useValue(api.snippets);
  const isLoading = useValue(api.isLoading);

  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [splitPercent, setSplitPercent] = useState(DEFAULT_SPLIT_PERCENT);
  const split = useMemo(
    () => ({ splitContainerRef, splitPercent, setSplitPercent }),
    [splitPercent]
  );

  const selectedId = useValue(api.selectedId);
  const selectedSnippet = useValue(api.selectedSnippet);
  const editForm = useValue(api.editForm);

  // Wrapped rather than passed: the view treats these as fire-and-forget, and the
  // async ones would otherwise hand it a floating promise per click.
  const handleAdd = useCallback(() => void api.handleAdd(), [api]);
  const handleRemove = useCallback((id: string) => void api.handleRemove(id), [api]);
  const handleSetDefault = useCallback((id: string) => void api.handleSetDefault(id), [api]);
  const handleDragEnd = useCallback(
    (activeId: string, overId: string) => void api.handleDragEnd(activeId, overId),
    [api]
  );
  const handleResetToDefaults = useCallback(() => void api.handleResetToDefaults(), [api]);

  return useMemo(
    () => ({
      isLoading,
      snippets,

      selectedId,
      selectedSnippet,
      editForm,

      split,

      handleSelect: api.handleSelect,
      handleUpdateEditForm: api.handleUpdateEditForm,
      handleAdd,
      handleRemove,
      handleSetDefault,
      handleDragEnd,
      handleResetToDefaults
    }),
    [
      api,
      isLoading,
      snippets,
      selectedId,
      selectedSnippet,
      editForm,
      split,
      handleAdd,
      handleRemove,
      handleSetDefault,
      handleDragEnd,
      handleResetToDefaults
    ]
  );
}
