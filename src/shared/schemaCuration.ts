/**
 * The user's schema curation and how it turns observed values into `enumValues`. Observations are
 * replaced by every analysis; curation changes only by the user. `projectSchema` combines them.
 */
import type {
  CollectionSchema,
  SchemaCuration,
  SchemaCurationEdit,
  SchemaField,
  SchemaFieldCuration,
  SchemaRules,
  SchemaValue
} from './connectionTypes';

/** The analyzer keeps at most this many distinct values for one path, in every mode. */
export const MAX_TRACKED_VALUES = 50;

/** The rules a collection starts with. `maxRatio` 0.2 is each value seen 5 times on average. */
export const DEFAULT_SCHEMA_RULES: SchemaRules = {
  enabled: true,
  maxValues: 20,
  maxRatio: 0.2,
  includeNumbers: true,
  includeArrayItems: true
};

export function defaultCuration(): SchemaCuration {
  return { rules: { ...DEFAULT_SCHEMA_RULES }, fields: [] };
}

/** The numeric BSON types, and `number` for a schema analyzed before the v2 analyzer. */
const NUMERIC_TYPES = new Set(['number', 'Int32', 'Double', 'Long', 'Decimal128']);

function isNumericType(type: string): boolean {
  return NUMERIC_TYPES.has(type);
}

/** One key for a path, for maps. Field names may hold dots, so this never splits on one. */
export function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

/** The dot path a query uses, for display and for copying. */
export function dotPath(path: readonly string[]): string {
  return path.join('.');
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

/** The field at `path`, or undefined. */
export function fieldAt(
  fields: readonly SchemaField[],
  path: readonly string[]
): SchemaField | undefined {
  let level: readonly SchemaField[] | undefined = fields;
  let found: SchemaField | undefined;
  for (const segment of path) {
    found = level?.find((field) => field.name === segment);
    if (!found) return undefined;
    level = found.nested;
  }
  return found;
}

export function curationFor(
  curation: SchemaCuration,
  path: readonly string[]
): SchemaFieldCuration | undefined {
  return curation.fields.find((entry) => samePath(entry.path, path));
}

/**
 * The values the rules give one field. Arrays and numbers count only when included; "always" takes
 * every tracked value. The ratio is distinct over seen values, and nulls are not seen.
 */
export function detectedValues(
  field: SchemaField,
  rules: SchemaRules,
  mode: SchemaFieldCuration['mode'],
  legacy: boolean
): string[] {
  if (mode === 'never') return [];
  if (legacy) return field.values?.map((entry) => entry.value) ?? field.enumValues ?? [];
  const always = mode === 'always';
  if (!field.values || (field.valuesOverflow && !always)) return [];
  const merged = new Map<string, number>();
  for (const entry of field.values) {
    if (!always && entry.item && !rules.includeArrayItems) continue;
    if (!always && isNumericType(entry.type) && !rules.includeNumbers) continue;
    merged.set(entry.value, (merged.get(entry.value) ?? 0) + entry.count);
  }
  if (merged.size === 0) return [];
  if (!always) {
    if (!rules.enabled) return [];
    const seen = [...merged.values()].reduce((sum, count) => sum + count, 0);
    if (merged.size > rules.maxValues || merged.size / seen > rules.maxRatio) return [];
  }
  return [...merged.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value]) => value);
}

/** The field's values after the user's edits: removals out, additions in at the end. */
function projectedValues(
  field: SchemaField,
  rules: SchemaRules,
  entry: SchemaFieldCuration | undefined,
  legacy: boolean
): string[] {
  const values = detectedValues(field, rules, entry?.mode, legacy);
  if (entry?.mode === 'never') return [];
  const removed = new Set(
    entry?.edits?.filter((edit) => edit.kind === 'remove').map((edit) => edit.value)
  );
  const out = values.filter((value) => !removed.has(value));
  for (const edit of entry?.edits ?? []) {
    if (edit.kind === 'add' && !out.includes(edit.value)) out.push(edit.value);
  }
  return out;
}

/** Recomputed `enumValues`; a field with over 50 values keeps them only while "always". */
function projectFields(
  fields: readonly SchemaField[],
  curation: SchemaCuration,
  legacy: boolean,
  prefix: readonly string[] = []
): SchemaField[] {
  return fields.map((field) => {
    const path = [...prefix, field.name];
    const entry = curationFor(curation, path);
    const values = projectedValues(field, curation.rules, entry, legacy);
    const { enumValues: _old, ...rest } = field;
    if (field.valuesOverflow && entry?.mode !== 'always') delete rest.values;
    const next: SchemaField = values.length > 0 ? { ...rest, enumValues: values } : rest;
    if (field.nested) next.nested = projectFields(field.nested, curation, legacy, path);
    return next;
  });
}

export function projectSchema(
  schema: CollectionSchema,
  curation: SchemaCuration
): CollectionSchema {
  return {
    ...schema,
    fields: projectFields(schema.fields, curation, schema.legacyValues === true)
  };
}

/** Legacy `enumValues` as `values`, kept unjudged, so an edit can be undone. */
export function asLegacySchema(schema: CollectionSchema): CollectionSchema {
  if (schema.version === 2 || schema.legacyValues) return schema;
  const convert = (fields: readonly SchemaField[]): SchemaField[] =>
    fields.map((field) => {
      const next: SchemaField = { ...field };
      if (field.enumValues?.length) {
        next.values = field.enumValues.map(
          (value): SchemaValue => ({ value, type: 'string', count: 0 })
        );
      }
      if (field.nested) next.nested = convert(field.nested);
      return next;
    });
  return { ...schema, fields: convert(schema.fields), legacyValues: true };
}

/** Legacy values the new projection would not offer become `legacy` "added" edits for review. */
export function legacyEdits(
  previous: readonly SchemaField[],
  next: readonly SchemaField[],
  curation: SchemaCuration,
  at: string,
  prefix: readonly string[] = []
): SchemaFieldCuration[] {
  const out: SchemaFieldCuration[] = [];
  for (const old of previous) {
    const path = [...prefix, old.name];
    const now = next.find((field) => field.name === old.name);
    if (!now) continue;
    const entry = curationFor(curation, path);
    if (old.enumValues?.length && entry?.mode !== 'never') {
      const offered = new Set(detectedValues(now, curation.rules, entry?.mode, false));
      const kept = old.enumValues.filter(
        (value) => !offered.has(value) && !entry?.edits?.some((edit) => edit.value === value)
      );
      if (kept.length > 0) {
        out.push({
          path,
          edits: kept.map((value) => ({ value, kind: 'add', at, legacy: true }))
        });
      }
    }
    if (old.nested && now.nested)
      out.push(...legacyEdits(old.nested, now.nested, curation, at, path));
  }
  return out;
}

/** `curation` with the legacy edits merged in, field by field. */
export function withLegacyEdits(
  curation: SchemaCuration,
  edits: readonly SchemaFieldCuration[]
): SchemaCuration {
  if (edits.length === 0) return curation;
  const fields = curation.fields.map((entry) => ({ ...entry }));
  for (const add of edits) {
    const existing = fields.find((entry) => samePath(entry.path, add.path));
    if (existing) existing.edits = [...(existing.edits ?? []), ...(add.edits ?? [])];
    else fields.push(add);
  }
  return { ...curation, fields };
}

function clampRules(rules: SchemaRules): SchemaRules {
  return {
    enabled: rules.enabled,
    maxValues: Math.min(MAX_TRACKED_VALUES, Math.max(1, Math.round(rules.maxValues))),
    maxRatio: Math.min(1, Math.max(0.01, rules.maxRatio)),
    includeNumbers: rules.includeNumbers,
    includeArrayItems: rules.includeArrayItems
  };
}

/** A field entry with nothing left in it goes, so the stored curation stays small. */
function tidy(fields: SchemaFieldCuration[]): SchemaFieldCuration[] {
  return fields.filter((entry) => entry.mode !== undefined || (entry.edits?.length ?? 0) > 0);
}

/** Pure; applied under the per-collection lock. Opposite edits cancel, so only changes remain. */
export function applyCurationEdit(
  curation: SchemaCuration,
  edit: SchemaCurationEdit,
  at: string
): SchemaCuration {
  if (edit.kind === 'reset') return defaultCuration();
  if (edit.kind === 'setRules') return { ...curation, rules: clampRules(edit.rules) };

  const fields: SchemaFieldCuration[] = curation.fields.map((existing) => {
    const copy: SchemaFieldCuration = { ...existing };
    if (existing.edits) copy.edits = existing.edits.slice();
    return copy;
  });
  let found = fields.find((candidate) => samePath(candidate.path, edit.path));
  if (!found) {
    found = { path: [...edit.path] };
    fields.push(found);
  }
  const entry: SchemaFieldCuration = found;
  const edits = entry.edits ?? [];

  switch (edit.kind) {
    case 'setMode':
      if (edit.mode === 'auto') delete entry.mode;
      else entry.mode = edit.mode;
      break;
    case 'undoEdit':
      entry.edits = edits.filter((existing) => existing.value !== edit.value);
      break;
    case 'addValue':
    case 'removeValue': {
      const kind = edit.kind === 'addValue' ? 'add' : 'remove';
      const opposite = edits.find(
        (existing) => existing.value === edit.value && existing.kind !== kind
      );
      if (opposite) entry.edits = edits.filter((existing) => existing !== opposite);
      else if (!edits.some((existing) => existing.value === edit.value)) {
        entry.edits = [...edits, { value: edit.value, kind, at }];
      }
      break;
    }
  }
  if (entry.edits?.length === 0) delete entry.edits;
  return { ...curation, fields: tidy(fields) };
}

/** How many things a curation changes: fields set to "always" or "never", plus value edits. */
export function curationChangeCount(curation: SchemaCuration): number {
  return curation.fields.reduce(
    (total, entry) => total + (entry.mode ? 1 : 0) + (entry.edits?.length ?? 0),
    0
  );
}

/** How many fields get values with these rules, for the rules tab's preview line. */
export function fieldsWithValues(
  schema: CollectionSchema,
  curation: SchemaCuration
): { count: number; paths: string[][] } {
  const paths: string[][] = [];
  const walk = (fields: readonly SchemaField[], prefix: readonly string[]) => {
    for (const field of fields) {
      const path = [...prefix, field.name];
      if (
        projectedValues(
          field,
          curation.rules,
          curationFor(curation, path),
          schema.legacyValues === true
        ).length > 0
      ) {
        paths.push(path);
      }
      if (field.nested) walk(field.nested, path);
    }
  };
  walk(schema.fields, []);
  return { count: paths.length, paths };
}
