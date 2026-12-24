/**
 * The view contract, stated explicitly.
 */
import type { TrpcClient } from '@renderer/platform/deps';

/**
 * Taken from the procedure's own output rather than restated: the row type lives
 * in `src/sidecar/sidebar/snippetsRepository.ts` and is not in `@shared`, so a hand
 * copy here would be a second source of truth that drifts silently.
 */
export type Snippet = Awaited<ReturnType<TrpcClient['snippets']['getAll']['query']>>[number];

export interface SnippetsModalProps {
  onClose?: () => void;
}

/** The three editable fields, as one value so the autosave can debounce them together. */
export interface SnippetEditForm {
  name: string;
  description: string;
  code: string;
}

/**
 * The list/editor splitter. Pure presentation — a DOM ref and a drag percentage —
 * so it stays React-owned in the bridge rather than crossing into the controller.
 */
export interface SnippetsSplit {
  /** React's `RefObject`, by its shape, so the controller imports no React. */
  splitContainerRef: { current: HTMLDivElement | null };
  splitPercent: number;
  setSplitPercent: (value: number) => void;
}

export interface SnippetsModalController {
  isLoading: boolean;
  snippets: Snippet[];

  selectedId: string | null;
  selectedSnippet: Snippet | null;
  editForm: SnippetEditForm;

  split: SnippetsSplit;

  handleSelect: (id: string) => void;
  handleUpdateEditForm: (field: keyof SnippetEditForm, value: string) => void;
  handleAdd: () => void;
  handleRemove: (id: string) => void;
  handleSetDefault: (id: string) => void;
  handleDragEnd: (activeId: string, overId: string) => void;
  handleResetToDefaults: () => void;
}
