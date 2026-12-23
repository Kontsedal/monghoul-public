/**
 * Shared search utilities for TableView and TreeView.
 *
 * Performance: A SearchIndex pre-computes a single lowercased string per document,
 * so searches do one `includes()` instead of a recursive tree walk.
 */
import { getRawValue, isExpandable } from './extendedJSONValues';

/**
 * Pre-built search index: one lowercased text blob per document.
 * Built once per dataset, queried O(1) per document per search.
 */
export interface SearchIndex {
  /** One lowercased text blob per document (keys + leaf values joined). */
  texts: string[];
  /** Quick membership test: does doc at position i match `term`? */
  matches(term: string): boolean[];
}

/** Recursively collect all keys and leaf values into a single string. */
function collectSearchText(obj: unknown, parts: string[]): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj !== 'object') {
    parts.push(String(obj));
    return;
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) collectSearchText(obj[i], parts);
    return;
  }
  if (isExpandable(obj)) {
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      parts.push(key);
      collectSearchText(value, parts);
    }
    return;
  }
  // Extended JSON leaf
  parts.push(getRawValue(obj));
}

/** Build a search index from an array of documents. O(N×M) once. */
export function buildSearchIndex(docs: unknown[]): SearchIndex {
  const texts: string[] = new Array(docs.length);
  for (let i = 0; i < docs.length; i++) {
    const parts: string[] = [];
    collectSearchText(docs[i], parts);
    texts[i] = parts.join('\0').toLowerCase();
  }
  return {
    texts,
    matches(term: string): boolean[] {
      const result = new Array<boolean>(texts.length);
      for (let i = 0; i < texts.length; i++) {
        result[i] = texts[i]!.includes(term);
      }
      return result;
    }
  };
}

/** Recursively check if any key or leaf value in a nested object matches the term. */
export function deepMatchesSearch(obj: unknown, lowerTerm: string): boolean {
  if (obj === null || obj === undefined) return false;
  if (typeof obj !== 'object') {
    return String(obj).toLowerCase().includes(lowerTerm);
  }
  if (Array.isArray(obj)) {
    return obj.some((item) => deepMatchesSearch(item, lowerTerm));
  }
  if (isExpandable(obj)) {
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (key.toLowerCase().includes(lowerTerm)) return true;
      if (deepMatchesSearch(value, lowerTerm)) return true;
    }
    return false;
  }
  // Extended JSON leaf — check raw value
  return getRawValue(obj).toLowerCase().includes(lowerTerm);
}

/** Check if a single key/value pair matches (text search on key name or leaf value). */
export function fieldMatchesSearch(
  keyName: string | number,
  value: unknown,
  lowerTerm: string
): boolean {
  if (String(keyName).toLowerCase().includes(lowerTerm)) return true;
  if (value !== null && value !== undefined && !isExpandable(value)) {
    if (getRawValue(value).toLowerCase().includes(lowerTerm)) return true;
  }
  return false;
}

/**
 * Build a stable cell match key per row: comma-separated matching column indices.
 * Empty string means no matches. Used for reference-stable memo comparisons.
 */
export function buildCellMatchKey(
  doc: Record<string, unknown>,
  columns: string[],
  lowerTerm: string
): string {
  const parts: number[] = [];
  for (let c = 0; c < columns.length; c++) {
    const col = columns[c]!;
    if (col.toLowerCase().includes(lowerTerm)) {
      parts.push(c);
      continue;
    }
    const raw = getRawValue(doc[col!]);
    if (raw.toLowerCase().includes(lowerTerm)) {
      parts.push(c);
    }
  }
  return parts.join(',');
}

/**
 * Find the next (or previous) page that contains at least one matching document.
 * Uses the SearchIndex for fast lookups instead of recursive tree walks.
 */
export function findPageWithMatch(
  allDocs: unknown[],
  fromPage: number,
  direction: 'next' | 'prev',
  pageSize: number,
  totalPages: number,
  lowerTerm: string,
  index?: SearchIndex
): number | null {
  const step = direction === 'next' ? 1 : -1;
  const matchFn = index
    ? (start: number, end: number) => {
        for (let i = start; i < end; i++) {
          if (index.texts[i]!.includes(lowerTerm)) return true;
        }
        return false;
      }
    : (start: number, end: number) =>
        allDocs.slice(start, end).some((d) => deepMatchesSearch(d, lowerTerm));

  // Scan from fromPage outward
  let page = fromPage + step;
  while (page >= 1 && page <= totalPages) {
    const start = (page - 1) * pageSize;
    if (matchFn(start, Math.min(start + pageSize, allDocs.length))) return page;
    page += step;
  }

  // Wrap around from the opposite end
  page = direction === 'next' ? 1 : totalPages;
  while (page !== fromPage) {
    const start = (page - 1) * pageSize;
    if (matchFn(start, Math.min(start + pageSize, allDocs.length))) return page;
    page += step;
  }

  return null;
}

/** Compute the pixel left offset for a given column index. */
export function computeColumnLeft(
  columns: string[],
  columnWidths: Map<string, number>,
  idxWidth: number,
  targetCol: number,
  defaultWidth: number,
  idColWidth: number
): number {
  let left = idxWidth;
  for (let c = 0; c < targetCol; c++) {
    left += columnWidths.get(columns[c]!) ?? (columns[c] === '_id' ? idColWidth : defaultWidth);
  }
  return left;
}

/** Scroll the container horizontally so the target column is visible. */
export function scrollColumnIntoView(
  scrollEl: HTMLElement | null,
  columns: string[],
  columnWidths: Map<string, number>,
  idxWidth: number,
  targetCol: number,
  defaultWidth: number,
  idColWidth: number,
  pinnedLeftOffsets: Map<string, number>
): void {
  if (!scrollEl || targetCol >= columns.length) return;
  const colName = columns[targetCol]!;

  // Pinned columns are always visible — no scroll needed
  if (pinnedLeftOffsets.has(colName)) return;

  const left = computeColumnLeft(
    columns,
    columnWidths,
    idxWidth,
    targetCol,
    defaultWidth,
    idColWidth
  );
  const colWidth = columnWidths.get(colName) ?? defaultWidth;
  const viewLeft = scrollEl.scrollLeft;
  const viewRight = viewLeft + scrollEl.clientWidth;

  if (left < viewLeft) {
    scrollEl.scrollLeft = left - idxWidth;
  } else if (left + colWidth > viewRight) {
    scrollEl.scrollLeft = left + colWidth - scrollEl.clientWidth;
  }
}
