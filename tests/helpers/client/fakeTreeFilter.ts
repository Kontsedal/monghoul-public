/**
 * A tree select editor with no listing and no server, for a view test that renders a connection
 * form. Its rows are the ones `treeFilterRows` builds from the filter it holds.
 */
import { computed, signal } from '@kontsedal/olas-core';
import type { TreeFilterEditor } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.editor';
import {
  TREE_FILTER_ENGINES,
  type TreeFilterEngine,
  treeFilterRows
} from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import { ruleAt, type TreeFilter } from '@shared/tree/treeChildFilters';
import { vi } from 'vitest';

export function fakeTreeFilterEditor(
  providerId: TreeFilterEngine['providerId'] = 'mongodb',
  initial: TreeFilter = {}
): TreeFilterEditor {
  const engine = TREE_FILTER_ENGINES[providerId];
  const filter = signal<TreeFilter>(initial);
  const search = signal('');
  return {
    rows: computed(() =>
      treeFilterRows({
        engine,
        filter: filter.value,
        listingOf: () => ({}),
        canLoad: false,
        expanded: new Set(),
        limits: new Map(),
        term: search.value
      })
    ),
    rootSuggestions: computed(() => []),
    search,
    limitError: signal<string | null>(null),
    addingAt: signal<readonly string[] | null>(null),
    canLoad: computed(() => false),
    hiddenDatabases: computed(() => 0),
    rootMode: computed(() => ruleAt(filter.value, []).mode),
    engine,
    filterNow: () => filter.peek(),
    toggleOpen: vi.fn(),
    isOpen: () => false,
    toggle: vi.fn(),
    setMode: vi.fn(),
    showAll: vi.fn(),
    hideAll: vi.fn(),
    add: vi.fn(() => true),
    remove: vi.fn(),
    more: vi.fn(),
    retry: vi.fn()
  } as TreeFilterEditor;
}
