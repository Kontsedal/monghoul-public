import type { monaco } from '@renderer/editor/monacoSetup';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { DbSchema } from '../types';
import type { FieldPathInfo } from './fieldPaths';

/**
 * The six schema-derived datasets a suggestion is built from, and the four lookups over them.
 *
 * Every one of the four answers the same shape of question — "scoped to this collection, or
 * merged across all of them when the query does not say which" — and none of them cares where
 * the cursor is. Split out of `queryCompletions.ts` on that seam.
 */
export interface CompletionDatasets {
  dbSchemas: DbSchema[];
  allCollectionNames: string[];
  allFieldPaths: string[];
  fieldPathsByCollection: Map<string, string[]>;
  typedFieldsByCollection: Map<string, FieldPathInfo[]>;
  enumsByCollection: Map<string, Map<string, string[]>>;
  allEnumValues: Map<string, string[]>;
  /** The Database Map's relationships of this database, for `$lookup`. Empty changes nothing. */
  relationshipHints?: readonly RelationshipHint[];
}

export interface DatasetLookups {
  /** Field paths scoped to the detected collection, or all paths as a fallback. */
  getFieldPaths(collectionName: string | null): string[];
  /** Enum values scoped to the detected collection, or all enums as a fallback. */
  getEnumValues(collectionName: string | null): Map<string, string[]>;
  /** Typed field paths for a collection, or the merged set as a fallback. */
  getTypedFieldPaths(collectionName: string | null): FieldPathInfo[];
  /** Markdown documentation for a field path, from its schema type info. */
  fieldTypeDoc(
    path: string,
    collectionName: string | null,
    prefix?: string
  ): monaco.IMarkdownString | undefined;
}

export function datasetLookups(data: CompletionDatasets): DatasetLookups {
  const {
    allFieldPaths,
    fieldPathsByCollection,
    typedFieldsByCollection,
    enumsByCollection,
    allEnumValues
  } = data;

  const getFieldPaths = (collectionName: string | null): string[] =>
    collectionName && fieldPathsByCollection.has(collectionName)
      ? fieldPathsByCollection.get(collectionName)!
      : allFieldPaths;

  const getEnumValues = (collectionName: string | null): Map<string, string[]> =>
    collectionName && enumsByCollection.has(collectionName)
      ? enumsByCollection.get(collectionName)!
      : allEnumValues;

  const getTypedFieldPaths = (collectionName: string | null): FieldPathInfo[] => {
    if (collectionName && typedFieldsByCollection.has(collectionName)) {
      return typedFieldsByCollection.get(collectionName)!;
    }
    const seen = new Set<string>();
    const all: FieldPathInfo[] = [];
    for (const paths of typedFieldsByCollection.values()) {
      for (const p of paths) {
        if (!seen.has(p.path)) {
          seen.add(p.path);
          all.push(p);
        }
      }
    }
    return all;
  };

  const fieldTypeDoc = (
    path: string,
    collectionName: string | null,
    prefix?: string
  ): monaco.IMarkdownString | undefined => {
    const info = getTypedFieldPaths(collectionName).find((f) => f.path === path);
    const parts: string[] = [];
    if (prefix) parts.push(prefix);
    if (info) parts.push(`Type: \`${info.types.join(' | ')}\``);
    return parts.length > 0 ? { value: parts.join('\n\n') } : undefined;
  };

  return { getFieldPaths, getEnumValues, getTypedFieldPaths, fieldTypeDoc };
}
