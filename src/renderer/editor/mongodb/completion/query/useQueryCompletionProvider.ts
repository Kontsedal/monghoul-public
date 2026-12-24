/** Registers the query editor's completion function, over datasets built once per schema change. */
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import type { DbSchema } from '../../types';
import { collectEnumValues } from '../completionHelpers';
import {
  buildQueryCompletionProvider,
  collectAllFieldPaths,
  collectFieldPathsWithInfo,
  ensureQueryGlobalProvider,
  type FieldPathInfo,
  type ProviderFn,
  queryEditorProviders
} from '../queryCompletions';

/** Answers a ref to the latest completion function, for the entry the editor adds on mount. */
export function useQueryCompletionProvider(
  dbSchemas: DbSchema[],
  relationshipHints: readonly RelationshipHint[],
  editorRef: RefObject<import('monaco-editor').editor.IStandaloneCodeEditor | null>
): RefObject<ProviderFn> {
  const providerFnRef = useRef<ProviderFn>(() => ({ suggestions: [] }));

  const allCollectionNames = useMemo(() => {
    return dbSchemas.map(({ collectionName }) => collectionName).sort();
  }, [dbSchemas]);

  // Build per-collection field path maps for scoped autocomplete
  const fieldPathsByCollection = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const { collectionName, schema } of dbSchemas) {
      map.set(collectionName, collectAllFieldPaths(schema.fields));
    }
    return map;
  }, [dbSchemas]);

  // Build per-collection field paths with type info for stage-aware completions
  const typedFieldsByCollection = useMemo(() => {
    const map = new Map<string, FieldPathInfo[]>();
    for (const { collectionName, schema } of dbSchemas) {
      map.set(collectionName, collectFieldPathsWithInfo(schema.fields));
    }
    return map;
  }, [dbSchemas]);

  // Deduplicated union of all field paths (fallback when collection can't be detected)
  const allFieldPaths = useMemo(() => {
    const set = new Set<string>();
    for (const paths of fieldPathsByCollection.values()) {
      for (const p of paths) set.add(p);
    }
    return [...set].sort();
  }, [fieldPathsByCollection]);

  // Build per-collection enum values maps for value suggestions
  const enumsByCollection = useMemo(() => {
    const map = new Map<string, Map<string, string[]>>();
    for (const { collectionName, schema } of dbSchemas) {
      const enums = collectEnumValues(schema.fields);
      if (enums.size > 0) {
        map.set(collectionName, enums);
      }
    }
    return map;
  }, [dbSchemas]);

  // Merged enum values across all collections (fallback)
  const allEnumValues = useMemo(() => {
    const merged = new Map<string, string[]>();
    for (const enums of enumsByCollection.values()) {
      for (const [path, values] of enums) {
        if (!merged.has(path)) {
          merged.set(path, [...values]);
        } else {
          const existing = merged.get(path)!;
          for (const v of values) {
            if (!existing.includes(v)) existing.push(v);
          }
        }
      }
    }
    return merged;
  }, [enumsByCollection]);

  /**
   * Register this editor's completion function in the singleton provider map (one global provider
   * dispatches by model URI). The dependencies are the six memoized completion datasets on
   * purpose: everything else biome asks for (`dbSchemas`, `rangeOnLine`, `makeSnippetItem`, …)
   * is rebuilt every render and would re-register the provider on every keystroke.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see the comment above — the dep list is the memoized dataset layer, deliberately, and every alternative re-registers the provider per render.
  useEffect(() => {
    ensureQueryGlobalProvider();

    const providerFn = buildQueryCompletionProvider({
      dbSchemas,
      allCollectionNames,
      allFieldPaths,
      fieldPathsByCollection,
      typedFieldsByCollection,
      enumsByCollection,
      allEnumValues,
      relationshipHints
    });

    // Store the latest provider function in the ref so the trampoline
    // registered in handleEditorDidMount always calls the fresh closure.
    providerFnRef.current = providerFn;

    // If the editor is already mounted (deps changed after mount),
    // update the map entry directly so the new closure takes effect immediately.
    const model = editorRef.current?.getModel();
    if (model) {
      queryEditorProviders.set(model.uri.toString(), providerFn);
    }
  }, [
    allFieldPaths,
    fieldPathsByCollection,
    allCollectionNames,
    enumsByCollection,
    allEnumValues,
    typedFieldsByCollection,
    relationshipHints
  ]);

  return providerFnRef;
}
