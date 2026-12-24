/**
 * Constants and pure helpers for the Schema modal, apart from the controller so the view can
 * import them without pulling in a controller module.
 */
import type { SchemaField } from '@shared/connectionTypes';
import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import { dotPath } from '@shared/schemaCuration';
import { isKnownSparse, isMixed } from '@shared/schemaSummary';
import type { FieldFilter } from './schemaModal.types';

/** The sample sizes the modal offers beside Re-analyze. */
export const SAMPLE_PRESETS = [100, 500, 1000, 5000, MONGO_SCHEMA_MAX_DOCUMENTS] as const;

/**
 * An analysis the user asks for samples at least this many documents.
 *
 * The Settings default is 50, which suits the editor's background runs. The modal and the editor
 * strip both start manual runs at this floor.
 */
export const MANUAL_MIN_SAMPLE = 100;

/** `1K`, `10K`: how a preset reads in the menu. */
export function sampleLabel(size: number): string {
  return size >= 1000 && size % 1000 === 0 ? `${size / 1000}K` : size.toLocaleString();
}

/**
 * A cancelled analysis is not a failure worth toasting. The server reports it as
 * an ordinary rejection whose message merely contains "cancelled", which is the
 * only signal available.
 */
export function isCancellation(message: string): boolean {
  return message.includes('cancelled');
}

type RowContext = {
  parent: SchemaField | undefined;
  path: string[];
  sampleSize: number;
  indexed: ReadonlySet<string>;
};

/** Whether one field passes the chip filter, on its own. */
export function passesFilter(
  field: SchemaField,
  filter: FieldFilter,
  context: RowContext
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'sparse':
      return isKnownSparse(field, context.parent, context.sampleSize);
    case 'mixed':
      return isMixed(field);
    case 'values':
      return (field.enumValues?.length ?? 0) > 0;
    case 'indexed':
      return context.indexed.has(dotPath(context.path));
  }
}

/**
 * Whether one field matches the search: its name, its dot path, one of its types, or one of its
 * values.
 */
export function matchesSearch(field: SchemaField, path: readonly string[], term: string): boolean {
  if (!term) return true;
  const needle = term.toLowerCase();
  return (
    field.name.toLowerCase().includes(needle) ||
    dotPath(path).toLowerCase().includes(needle) ||
    field.types.some((type) => type.toLowerCase().includes(needle)) ||
    (field.enumValues ?? []).some((value) => value.toLowerCase().includes(needle))
  );
}

/**
 * The fields to show: each one that passes both the filter and the search, and every ancestor
 * of one that does, so a match deep in a document keeps its path on screen. Keyed by
 * `JSON.stringify(path)`.
 */
export function visiblePaths(
  fields: readonly SchemaField[],
  options: { filter: FieldFilter; term: string; sampleSize: number; indexed: ReadonlySet<string> }
): Set<string> {
  const visible = new Set<string>();
  const walk = (
    level: readonly SchemaField[],
    parent: SchemaField | undefined,
    prefix: string[]
  ) => {
    let any = false;
    for (const field of level) {
      const path = [...prefix, field.name];
      const self =
        passesFilter(field, options.filter, {
          parent,
          path,
          sampleSize: options.sampleSize,
          indexed: options.indexed
        }) && matchesSearch(field, path, options.term);
      const child = field.nested ? walk(field.nested, field, path) : false;
      if (self || child) {
        visible.add(JSON.stringify(path));
        any = true;
      }
    }
    return any;
  };
  walk(fields, undefined, []);
  return visible;
}
