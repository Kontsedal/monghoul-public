/**
 * The two pure projections of the user's snippets.
 *
 * Both take the snippet list (the olas `snippetsQuery` data) rather than reading it themselves, so
 * a controller reads the list via `createQuery(ctx, snippetsQuery)` and calls these at the point it needs a
 * string — `.peek()` at click time for `getDefaultCodeFor`, `.value` inside a `computed` for
 * `getSnippetListFor` (the sidebar's context-menu submenu re-mints when the query resolves). While
 * the list is still loading (`undefined`) both fall back to the hardcoded `codeTemplates`.
 */

import type { Snippet } from '@renderer/data/queries/snippets';
import { codeTemplates } from '@renderer/workspace/codeTemplates';
import { fillCollectionName } from '@shared/snippetPlaceholder';

/** One row of the context-menu "open with snippet" submenu. */
export interface SnippetListItem {
  id: string;
  name: string;
  description: string;
  code: string;
}

/**
 * The default query code for a new tab on `collectionName`: the snippet flagged
 * `isDefaultQuery` (or the first snippet if none is flagged), with `{{collectionName}}`
 * filled in escaped for its place (`fillCollectionName`); the hardcoded default while the
 * list is loading or empty.
 */
export function getDefaultCodeFor(
  snippets: readonly Snippet[] | undefined,
  collectionName: string
): string {
  if (!snippets) return codeTemplates.getDefault(collectionName);
  const defaultSnippet = snippets.find((s) => s.isDefaultQuery) ?? snippets[0];
  if (!defaultSnippet) return codeTemplates.getDefault(collectionName);
  return fillCollectionName(defaultSnippet.code, collectionName);
}

/**
 * The non-default snippets for `collectionName`, each with `{{collectionName}}`
 * interpolated; the hardcoded snippet set while the list is loading.
 */
export function getSnippetListFor(
  snippets: readonly Snippet[] | undefined,
  collectionName: string
): SnippetListItem[] {
  if (!snippets) return codeTemplates.getSnippets(collectionName);
  return snippets
    .filter((s) => !s.isDefaultQuery)
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      code: fillCollectionName(s.code, collectionName)
    }));
}
