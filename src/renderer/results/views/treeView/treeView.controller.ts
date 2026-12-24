/**
 * The TreeView's controller. A single document (`findOne`) hangs off an empty root with no header
 * row, so its field paths start with a dot.
 */
import {
  type CtrlApi,
  type Ctx,
  computed,
  debounced,
  defineController,
  signal
} from '@kontsedal/olas-core';
import {
  createDocumentSelection,
  type DocumentSelectionState
} from '@renderer/results/documentSelection';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import { isExpandable } from '@renderer/results/values/extendedJSONValues';
import {
  deepMatchesSearch,
  fieldMatchesSearch,
  findPageWithMatch,
  type SearchIndex
} from '@renderer/results/values/searchUtils';
import { searchIndex } from '@renderer/workspace/searchIndex';
import type { TreeConfig } from '@shared/types';
import type { FlatRow, SearchConfig } from './treeView.types';

const SEARCH_DEBOUNCE_MS = 250;
const TREE_CONFIG_DEBOUNCE_MS = 500;
const DEFAULT_KEY_COL_WIDTH = 280;
const STICKY_HEADERS_KEY = 'monghoul-tree-sticky-headers';

// Pure helpers, imported by the view's tests.

export function flattenDocuments(
  data: unknown,
  expandedPaths: Set<string>,
  startIndex: number,
  pageSize: number,
  search: SearchConfig,
  searchIndex?: SearchIndex
): FlatRow[] {
  const rows: FlatRow[] = [];
  const searching = search.mode !== 'none';

  const addChildren = (
    obj: Record<string, unknown> | unknown[],
    level: number,
    parentPath: string,
    documentIndex: number,
    document: Record<string, unknown>,
    docMatches: boolean,
    dimmed: boolean
  ) => {
    const entries = Array.isArray(obj)
      ? obj.map((item, i) => [i, item] as [number, unknown])
      : Object.entries(obj);

    for (const [key, value] of entries) {
      const path = Array.isArray(obj) ? `${parentPath}[${key}]` : `${parentPath}.${key}`;
      const expandable = isExpandable(value);
      const userExpanded = expandedPaths.has(path);

      let highlighted = false;
      if (searching && docMatches && search.mode === 'text') {
        highlighted = fieldMatchesSearch(key, value, search.term);
      }

      rows.push({
        id: path,
        kind: 'field',
        level,
        keyName: key,
        value,
        path,
        expandable,
        expanded: userExpanded,
        documentIndex,
        document,
        highlighted,
        dimmed
      });

      if (expandable && userExpanded) {
        addChildren(
          value as Record<string, unknown> | unknown[],
          level + 1,
          path,
          documentIndex,
          document,
          docMatches,
          dimmed
        );
      }
    }
  };

  if (Array.isArray(data)) {
    const slice = data.slice(startIndex, startIndex + pageSize);
    // Use pre-built index for document matching when available
    let matchResults: boolean[] | null = null;
    if (searching && search.mode === 'text' && searchIndex) {
      matchResults = searchIndex.matches(search.term);
    }

    for (let i = 0; i < slice.length; i++) {
      const doc = slice[i] as Record<string, unknown>;
      const docIndex = startIndex + i;
      const docPath = `doc[${docIndex}]`;
      const userExpanded = expandedPaths.has(docPath);

      let docMatches = false;
      if (searching && search.mode === 'text') {
        docMatches = matchResults ? matchResults[docIndex]! : deepMatchesSearch(doc, search.term);
      }

      const dimmed = searching && !docMatches;

      const showExpanded = userExpanded && !dimmed;

      rows.push({
        id: docPath,
        kind: 'document-header',
        level: 0,
        keyName: docIndex,
        value: doc,
        path: docPath,
        expandable: true,
        expanded: showExpanded,
        documentIndex: docIndex,
        document: doc,
        highlighted: searching && docMatches,
        dimmed
      });

      if (showExpanded) {
        addChildren(doc, 1, docPath, docIndex, doc, docMatches, dimmed);
      }
    }
  } else if (typeof data === 'object' && data !== null) {
    // A single document's fields are level-0 rows; matching works as in the array branch.
    const doc = data as Record<string, unknown>;
    let docMatches = false;
    if (searching && search.mode === 'text') {
      docMatches = deepMatchesSearch(doc, search.term);
    }
    addChildren(doc, 0, '', 0, doc, docMatches, searching && !docMatches);
  }

  return rows;
}

// Collect paths that should auto-expand for a search match (generic matcher)
function collectMatchingPaths(
  obj: Record<string, unknown> | unknown[],
  parentPath: string,
  subtreeMatches: (value: unknown) => boolean,
  paths: Set<string>
) {
  const entries = Array.isArray(obj)
    ? obj.map((item, i) => [i, item] as [number, unknown])
    : Object.entries(obj);

  for (const [key, value] of entries) {
    const path = Array.isArray(obj) ? `${parentPath}[${key}]` : `${parentPath}.${key}`;
    if (isExpandable(value) && subtreeMatches(value)) {
      paths.add(path);
      collectMatchingPaths(
        value as Record<string, unknown> | unknown[],
        path,
        subtreeMatches,
        paths
      );
    }
  }
}

/** `includeRoot` is true for array documents, which have a header row. */
function collectExpandablePaths(
  obj: unknown,
  parentPath: string,
  paths: string[],
  includeRoot = true
) {
  if (!isExpandable(obj)) return;
  if (includeRoot) paths.push(parentPath);

  if (Array.isArray(obj)) {
    obj.forEach((item, i) => {
      collectExpandablePaths(item, `${parentPath}[${i}]`, paths);
    });
  } else if (typeof obj === 'object' && obj !== null) {
    for (const [key, value] of Object.entries(obj)) {
      collectExpandablePaths(value, `${parentPath}.${key}`, paths);
    }
  }
}

/** The `expandedPaths` seed: the first 3 documents of the given page, expanded. */
function seedExpanded(data: unknown, currentPage: number, pageSize: number): Set<string> {
  const initial = new Set<string>();
  if (Array.isArray(data)) {
    const si = (currentPage - 1) * pageSize;
    for (let i = 0; i < Math.min(3, data.length); i++) {
      initial.add(`doc[${si + i}]`);
    }
  }
  return initial;
}

// Feature props: the full shape ResultViewer passes, re-exported by index.tsx.

export interface TreeViewProps {
  data: unknown;
  onValueEdit?: (path: string, value: unknown) => void;
  isEditable?: boolean;
  /** The path the edit bar writes to: its row carries the mark. */
  editingPath?: string | null;
  currentPage?: number;
  pageSize?: number;
  totalPages?: number;
  onPageChange?: (page: number) => void;
  onEditDocument?: (documentIndex: number, document: Record<string, unknown>) => void;
  initialTreeConfig?: TreeConfig;
  /** The hub's persist. May RETURN the write — see `tableView.types.ts`'s note on the same prop. */
  onTreeConfigChange?: (config: TreeConfig) => unknown;
  /** Called when the focused row changes (drives preview drawer content) */
  onFocusedDocChange?: (doc: Record<string, unknown> | null, docIndex: number | null) => void;
  /** Toggle the preview drawer (Cmd/Ctrl+I) */
  onTogglePreview?: () => void;
  /** Whether the preview drawer is currently open */
  previewOpen?: boolean;
  /** The result menus' actions; absent only for a view drawn alone. */
  resultActions?: ResultActions;
  /** The result's generation: an open menu closes when it changes. */
  resultGeneration?: string;
}

/** Construction-seed props (read once by `useSession`); the rest are pushed live. */
export interface TreeViewControllerProps {
  data: unknown;
  currentPage: number;
  pageSize: number;
  initialTreeConfig?: TreeConfig;
  /** The selection shared by table and tree. */
  selection?: DocumentSelectionState;
}

export const treeViewController = defineController(
  (ctx: Ctx, props: TreeViewControllerProps) => {
    // Pushed inputs, kept live by the bridge.
    const data = signal<unknown>(props.data);
    const currentPage = signal<number>(props.currentPage);
    const pageSize = signal<number>(props.pageSize);
    const totalPages = signal<number | undefined>(undefined);
    const onPageChangeCmd = signal<((page: number) => void) | undefined>(undefined);
    const onTreeConfigChangeCmd = signal<((config: TreeConfig) => unknown) | undefined>(undefined);

    const startIndex = computed(() =>
      Array.isArray(data.value) ? (currentPage.value - 1) * pageSize.value : 0
    );

    const keyColWidth = signal<number>(
      props.initialTreeConfig?.keyColWidth ?? DEFAULT_KEY_COL_WIDTH
    );
    const persistWidth = debounced(keyColWidth, TREE_CONFIG_DEBOUNCE_MS);
    let widthPersistPrimed = false;
    /** The last write the effect started, so the close-path flush can WAIT for it. */
    let lastWidthWrite: Promise<unknown> | undefined;
    ctx.effect(() => {
      const w = persistWidth.value; // track only the debounced settle
      if (!widthPersistPrimed) {
        // The construction run reads the seed value, which is never persisted.
        widthPersistPrimed = true;
        return;
      }
      lastWidthWrite = Promise.resolve(onTreeConfigChangeCmd.peek()?.({ keyColWidth: w })).catch(
        () => undefined
      );
    });

    /** A quit does not unmount, so `pendingWrites` asks for the width write. */
    const unregisterWidthFlush = ctx.deps.pendingWrites.register(() => {
      persistWidth.flush();
      return lastWidthWrite;
    });

    // An absent key means on; the toggle writes `String(next)`.
    const stickyHeaders = signal<boolean>(ctx.deps.kv.get(STICKY_HEADERS_KEY) !== 'false');

    const searchInput = signal('');
    const debouncedInput = debounced(searchInput, SEARCH_DEBOUNCE_MS);
    // `searchTerm` short-circuits to '' on an empty input and otherwise reads the debounced value.
    const searchTerm = computed(() => (searchInput.value ? debouncedInput.value : ''));
    const searchMode = computed<SearchConfig>(() => {
      const trimmed = searchTerm.value.trim().toLowerCase();
      if (!trimmed) return { mode: 'none' };
      return { mode: 'text', term: trimmed };
    });
    const highlightTerm = computed(() =>
      searchMode.value.mode === 'text' ? searchTerm.value : ''
    );
    const showSearch = signal(false);

    const expandedPaths = signal<Set<string>>(
      seedExpanded(props.data, props.currentPage, props.pageSize)
    );

    // The search index is built in the Web Worker, lazily on first search.
    const searchIdx = searchIndex(ctx, {
      docs: () => (Array.isArray(data.value) ? (data.value as unknown[]) : undefined),
      enabled: () => searchMode.value.mode !== 'none'
    });

    // An effect, not a computed: re-seed expansion on a page change, clearing the search only on a
    // user page change.
    let pendingSearchNav = false;
    let prevPage = props.currentPage;
    let prevSize = props.pageSize;
    ctx.effect(() => {
      const p = currentPage.value;
      const s = pageSize.value;
      if (p === prevPage && s === prevSize) return; // fires only on a real page/size change
      const isSearchNav = pendingSearchNav;
      prevPage = p;
      prevSize = s;
      pendingSearchNav = false; // consume the flag either way
      expandedPaths.set(seedExpanded(data.peek(), p, s));
      if (!isSearchNav) {
        // Clearing the input clears the term and the pending debounce.
        searchInput.set('');
        debouncedInput.cancel();
        showSearch.set(false);
      }
    });

    // Only adds, so the order with the reset does not matter.
    ctx.effect(() => {
      const mode = searchMode.value;
      const d = data.value;
      const si = startIndex.value;
      const ps = pageSize.value;
      const idx = searchIdx.value;
      if (mode.mode === 'none') return;

      const term = mode.term;
      const subtreeMatches = (v: unknown) => deepMatchesSearch(v, term);
      const pathsToAdd = new Set<string>();

      if (Array.isArray(d)) {
        const matchResults = idx?.matches(term);
        const slice = (d as unknown[]).slice(si, si + ps);
        for (let i = 0; i < slice.length; i++) {
          const doc = slice[i] as Record<string, unknown>;
          const docIndex = si + i;
          const docPath = `doc[${docIndex}]`;
          const docHit = matchResults ? matchResults[docIndex] : deepMatchesSearch(doc, term);
          if (docHit) {
            pathsToAdd.add(docPath);
            collectMatchingPaths(doc, docPath, subtreeMatches, pathsToAdd);
          }
        }
      } else if (typeof d === 'object' && d !== null) {
        // No header path; matches open from the empty root.
        const doc = d as Record<string, unknown>;
        if (deepMatchesSearch(doc, term)) {
          collectMatchingPaths(doc, '', subtreeMatches, pathsToAdd);
        }
      }

      if (pathsToAdd.size > 0) {
        // peek so this write does not re-trigger the effect.
        const next = new Set(expandedPaths.peek());
        for (const p of pathsToAdd) next.add(p);
        expandedPaths.set(next);
      }
    });

    ctx.onDispose(unregisterWidthFlush);
    ctx.onDispose(() => {
      // Flush the width, drop a half-typed term; the effect above is still subscribed.
      persistWidth.flush();
      persistWidth.dispose();
      debouncedInput.dispose();
    });

    const flatRows = computed<FlatRow[]>(() =>
      flattenDocuments(
        data.value,
        expandedPaths.value,
        startIndex.value,
        pageSize.value,
        searchMode.value,
        searchIdx.value
      )
    );

    const matchingFieldIndices = computed<number[]>(() => {
      if (searchMode.value.mode === 'none') return [];
      const indices: number[] = [];
      const rows = flatRows.value;
      for (let i = 0; i < rows.length; i++) {
        if (rows[i]!.highlighted && rows[i]!.kind === 'field') {
          indices.push(i);
        }
      }
      return indices;
    });

    const matchCount = computed<number>(() => matchingFieldIndices.value.length);

    /** Matches on other pages, from the search index only; null while it builds. */
    const otherPageMatches = computed<number | null>(() => {
      const mode = searchMode.value;
      const d = data.value;
      if (mode.mode !== 'text' || !Array.isArray(d)) return 0;
      const start = startIndex.value;
      if (start === 0 && d.length <= pageSize.value) return 0;
      const results = searchIdx.value?.matches(mode.term);
      if (!results) return null;
      const end = Math.min(start + pageSize.value, d.length);
      let count = 0;
      for (let i = 0; i < d.length; i++) {
        if ((i < start || i >= end) && results[i]) count++;
      }
      return count;
    });

    const pageDocumentIndices = computed<number[]>(() => {
      const d = data.value;
      if (!Array.isArray(d)) return [];
      const arr = d as unknown[];
      const start = startIndex.value;
      const end = Math.min(start + pageSize.value, arr.length);
      const indices: number[] = [];
      for (let i = start; i < end; i++) indices.push(i);
      return indices;
    });

    const onToggle = (path: string): void => {
      const prev = expandedPaths.peek();
      const next = new Set(prev);
      if (next.has(path)) {
        // Collapse: also remove all children
        for (const p of prev) {
          if (p.startsWith(`${path}.`) || p.startsWith(`${path}[`)) {
            next.delete(p);
          }
        }
        next.delete(path);
      } else {
        next.add(path);
      }
      expandedPaths.set(next);
    };

    const onExpandAll = (): void => {
      const allPaths: string[] = [];
      const d = data.peek();
      const si = startIndex.peek();
      const ps = pageSize.peek();
      if (Array.isArray(d)) {
        const slice = (d as unknown[]).slice(si, si + ps);
        for (let i = 0; i < slice.length; i++) {
          const docPath = `doc[${si + i}]`;
          collectExpandablePaths(slice[i], docPath, allPaths);
        }
      } else if (typeof d === 'object' && d !== null) {
        // From the empty root, so paths carry the leading dot.
        collectExpandablePaths(d, '', allPaths, false);
      }
      expandedPaths.set(new Set(allPaths));
    };

    const onCollapseAll = (): void => {
      expandedPaths.set(new Set());
    };

    const onSearchInput = (value: string): void => {
      // The debounce (250ms) and the `searchTerm` short-circuit do the rest.
      searchInput.set(value);
    };

    const onFlushSearch = (): void => {
      debouncedInput.flush();
    };

    const onToggleSearch = (): void => {
      if (showSearch.peek()) {
        // Closing clears the input (→ searchTerm '' via the short-circuit) and the timer.
        searchInput.set('');
        debouncedInput.cancel();
      }
      showSearch.set(!showSearch.peek());
    };

    const onToggleStickyHeaders = (): void => {
      const next = !stickyHeaders.peek();
      ctx.deps.kv.set(STICKY_HEADERS_KEY, String(next));
      stickyHeaders.set(next);
    };

    const onKeyColWidthChange = (width: number): void => {
      keyColWidth.set(width);
    };

    const findPageWithMatchCb = (fromPage: number, direction: 'next' | 'prev'): number | null => {
      const onPage = onPageChangeCmd.peek();
      const d = data.peek();
      if (!onPage || !Array.isArray(d)) return null;
      const mode = searchMode.peek();
      const term = mode.mode === 'text' ? mode.term : '';
      if (!term) return null;
      const allDocs = d as unknown[];
      const ps = pageSize.peek();
      const totalPg = totalPages.peek() ?? Math.ceil(allDocs.length / ps);
      const target = findPageWithMatch(
        allDocs,
        fromPage,
        direction,
        ps,
        totalPg,
        term,
        searchIdx.peek()
      );
      // The view calls `onPageChange` right after, so this flags that page change.
      if (target !== null) pendingSearchNav = true;
      return target;
    };

    const getSelectedDocs = (selected: ReadonlySet<number>): Record<string, unknown>[] => {
      const d = data.peek();
      if (!Array.isArray(d)) return [];
      return pageDocumentIndices
        .peek()
        .filter((i) => selected.has(i))
        .map((i) => (d as unknown[])[i] as Record<string, unknown>);
    };

    /** Shared with the other document view, bound to the result's generation. */
    const selection = props.selection ?? createDocumentSelection();
    // The anchor is a position in the other view's order: a range starts afresh.
    selection.setAnchor(null);

    return {
      // Pushed-input setters (bridge writes these).
      setData: (v: unknown) => data.set(v),
      setCurrentPage: (v: number) => currentPage.set(v),
      setPageSize: (v: number) => pageSize.set(v),
      setTotalPages: (v: number | undefined) => totalPages.set(v),
      setOnPageChange: (fn: ((page: number) => void) | undefined) => onPageChangeCmd.set(fn),
      setOnTreeConfigChange: (fn: ((config: TreeConfig) => void) | undefined) =>
        onTreeConfigChangeCmd.set(fn),

      // State / computeds the view reads (via the bridge's `use()`).
      flatRows,
      startIndex,
      expandedPaths,
      pageDocumentIndices,
      selection,
      searchInput,
      searchMode,
      highlightTerm,
      matchingFieldIndices,
      matchCount,
      otherPageMatches,
      showSearch,
      stickyHeaders,
      keyColWidth,

      // Commands.
      onToggle,
      onExpandAll,
      onCollapseAll,
      onSearchInput,
      onFlushSearch,
      onToggleSearch,
      onToggleStickyHeaders,
      onKeyColWidthChange,
      findPageWithMatchCb,
      getSelectedDocs
    };
  },
  { name: 'treeView' }
);

export type TreeViewApi = CtrlApi<typeof treeViewController>;
