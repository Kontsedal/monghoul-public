/**
 * Generate Data for a SQL table, shared by the window and the sidecar. Each writable column is a
 * top-level field; an off column stays out of the INSERT, so the server fills its default. Both
 * sides ask `generateProblem` before any write.
 */
import type { FieldNode, FieldType, PrimitiveValueConfig } from '../../types';
import { clampRange, NUMBER_KINDS, type SqlValueKind, type SqlValueType } from './sqlGenerateTypes';
import {
  mappingProblem,
  requiredColumns,
  type SqlImportColumn,
  type SqlImportTable
} from './sqlTableImport';

/** The most rows one generation writes. */
export const GENERATE_MAX_ROWS = 100_000;
/** The parent rows the run samples for a foreign key; the preview takes fewer. */
export const GENERATE_PARENT_SAMPLE_ROWS = 10_000;
/** The parent rows the preview samples. */
export const GENERATE_PREVIEW_PARENT_ROWS = 20;
/** The characters of the run's tag in a unique text: `<value>-<tag>-<n>`. */
export const GENERATE_TAG_LENGTH = 4;

/** A foreign key of the table, with a sample of its parent's key rows. */
export interface SqlGenerateForeignKey {
  name: string;
  /** The columns of this table, in key order. */
  columns: string[];
  parent: { schema: string; name: string };
  /** The parent's referenced columns, in key order. */
  parentColumns: string[];
  /** Up to `GENERATE_PARENT_SAMPLE_ROWS` parent key rows, one text per key column. */
  sample: (string | null)[][];
  /** Why the parent cannot be read (no SELECT privilege), or null. */
  refusal: string | null;
}

/** One column of the table, as generation reads it. */
export interface SqlGenerateColumn extends SqlImportColumn {
  /** The column's type, parsed. */
  value: SqlValueType;
  /** A column of a primary key, a unique constraint or a unique index: no value may repeat. */
  unique: boolean;
  /** The name of the first foreign key that holds the column, or null. */
  foreignKey: string | null;
  /** The current maximum of a unique number column, as text; null for an empty table or none. */
  maximum: string | null;
}

export interface SqlGenerateTable {
  engine: 'postgresql' | 'clickhouse' | 'sqlite';
  columns: SqlGenerateColumn[];
  primaryKey: string[];
  foreignKeys: SqlGenerateForeignKey[];
  /** The CHECK constraints of the table: the run does not read them. */
  checkCount: number;
  /** The live catalog's digest: `start` refuses a table that changed since the preview. */
  fingerprint: string;
}

/**
 * The writer's facts beside the import's describe: types, unique keys, foreign keys, CHECKs,
 * maxima.
 */
export interface SqlGenerationFacts {
  /** Each column's type, parsed with the catalog's hints. */
  types: Record<string, SqlValueType>;
  /** The column sets of the primary key, the unique constraints and the unique indexes. */
  uniqueKeys: string[][];
  foreignKeys: SqlGenerateForeignKey[];
  checkCount: number;
  /** The maximum of a unique number, date or timestamp column, as text; null for none. */
  maxima: Record<string, string | null>;
  /** ClickHouse's sorting key; PostgreSQL has none. */
  sortingKey?: string[];
  /** Generation's own refusal text for a column it does not write, such as a ClickHouse Array. */
  refusals?: Record<string, string>;
}

/**
 * The generation table. Every column of a compound unique key counts as unique, which always
 * holds. A ClickHouse column the writer refuses takes its default.
 */
export function generateTableOf(
  engine: SqlGenerateTable['engine'],
  table: SqlImportTable,
  facts: SqlGenerationFacts
): SqlGenerateTable {
  const unique = new Set(facts.uniqueKeys.flat());
  return {
    engine,
    columns: table.columns.map((column) => ({
      ...column,
      refusal: facts.refusals?.[column.name] ?? column.refusal,
      hasDefault: column.hasDefault || (engine === 'clickhouse' && column.refusal !== null),
      value: facts.types[column.name] ?? { kind: 'unsupported', text: column.type },
      unique: unique.has(column.name),
      foreignKey: facts.foreignKeys.find((key) => key.columns.includes(column.name))?.name ?? null,
      maximum: facts.maxima[column.name] ?? null
    })),
    primaryKey: table.primaryKey,
    foreignKeys: facts.foreignKeys,
    checkCount: facts.checkCount,
    fingerprint: table.fingerprint
  };
}

/** A field's generator, a count up from the column's maximum, or a parent row. */
export type SqlGenerateSource = 'value' | 'sequence' | 'parent';

/** One column's choice: `node.enabled` false leaves the column out of the INSERT. */
export interface SqlGenerateField {
  column: string;
  source: SqlGenerateSource;
  /** The generator's field node; its name is the column's name. */
  node: FieldNode;
}

/** A Faker method by a column's name, from the window's name map; undefined for none. */
export type FakerSuggestion = (column: string) => { category: string; method: string } | undefined;

/** A generation on a read-only profile: refused before any catalog read for the write. */
export const GENERATE_READ_ONLY_TEXT =
  'This connection is read-only. Change its access mode to generate rows.';
export const GENERATE_COUNT_TEXT = `Generate 1 to ${GENERATE_MAX_ROWS.toLocaleString('en-US')} rows.`;
export const GENERATE_NO_COLUMN_TEXT = 'Turn on at least one column.';
/** A table that changed between the window's read and the start. */
export const GENERATE_TABLE_CHANGED_TEXT =
  'The table changed since Generate Data read it. Open Generate Data again.';

export const generateRequiredText = (missing: readonly string[]) =>
  `Turn on ${missing.join(', ')}: ${missing.length === 1 ? 'it has' : 'they have'} no default and cannot be NULL.`;
export const unsupportedTypeText = (column: string, type: string) =>
  `Monghoul cannot generate ${column} (${type}). Turn it off: the column then takes NULL or its default.`;
/** A ClickHouse column generation does not write: the server gives it its type's default. */
export const generateNestedText = (column: string, type: string) =>
  `Monghoul does not generate ${column} (${type}), because the writer cannot write it exactly. The server gives it its default, as an empty ${type.replace(/\(.*$/s, '')}.`;
/** A ClickHouse aggregate state column: the server gives it an empty state. */
export const generateAggregateText = (column: string) =>
  `Monghoul does not generate ${column}, because it holds aggregate states. The server gives it an empty state.`;
export const unsupportedRequiredText = (column: string, type: string) =>
  `Monghoul cannot generate ${column} (${type}), and it has no default and cannot be NULL.`;
export const notNullText = (column: string) =>
  `${column} cannot be NULL. Set its null percent to 0.`;
export const sequenceTypeText = (column: string, type: string) =>
  `Count up needs a number column. ${column} is ${type}.`;
export const noForeignKeyText = (column: string) =>
  `${column} has no foreign key, so it cannot pick a parent row.`;
/** Two foreign keys on one column: a parent row of one may break the other. */
export const overlappingKeysText = (column: string, keys: readonly string[]) =>
  `${column} belongs to the foreign keys ${keys.join(' and ')}. Monghoul picks parent rows for one foreign key at a time, so it cannot fill ${column}: turn the column off or give it values.`;
export const foreignKeyPartText = (key: SqlGenerateForeignKey) =>
  `Pick parent rows for every column of the foreign key ${key.name} (${key.columns.join(', ')}), or for none of them.`;
const parentLabel = (key: SqlGenerateForeignKey) => `${key.parent.schema}.${key.parent.name}`;
/** A parent the user may not read: its key columns take NULL, or the review refuses. */
export const parentPrivilegeText = (parent: { schema: string; name: string }) =>
  `You have no SELECT privilege on ${parent.schema}.${parent.name}.`;
export const parentEmptyText = (key: SqlGenerateForeignKey) =>
  `${key.columns.join(', ')} must pick a row of ${parentLabel(key)}, and it has no rows. Generate rows into ${parentLabel(key)} first.`;
export const parentNullNote = (key: SqlGenerateForeignKey) =>
  `${key.columns.join(', ')} takes NULL in every row: ${key.refusal ?? `${parentLabel(key)} has no rows.`}`;
export const uniqueBooleanText = (column: string) =>
  `${column} is unique and true or false: it holds 2 rows at most.`;
export const uniqueLengthText = (column: string, length: number, needed: number, count: number) =>
  `${column} is unique and holds ${length} characters. ${count.toLocaleString('en-US')} rows need at least ${needed}.`;
export const uniqueRangeText = (column: string, type: string, start: string, max: string) =>
  `${column} is unique and counts up from ${start}, past the largest ${type} (${max}).`;
/** Count up on a column that is not unique: the run still writes `start + row`. */
export const sequenceRangeText = (column: string, type: string, start: string, max: string) =>
  `${column} counts up from ${start}, past the largest ${type} (${max}).`;
/** A compound foreign key takes its parent row whole, so its null percent is locked at 0. */
export const compoundParentNullText = (key: string) =>
  `The columns of the foreign key ${key} take one parent row together, so the null percent stays 0.`;
export const checkNote = (count: number) =>
  `The table has ${count} CHECK ${count === 1 ? 'constraint' : 'constraints'}. Monghoul does not read them: a row that fails one stops the run.`;

/** The field tree's type of a column's value. */
function fieldTypeOf(kind: SqlValueKind): FieldType {
  if (NUMBER_KINDS.has(kind) || kind === 'interval') return 'number';
  if (kind === 'boolean') return 'boolean';
  if (kind === 'date' || kind === 'timestamp' || kind === 'time') return 'date';
  if (kind === 'json') return 'object';
  if (kind === 'array') return 'array';
  return 'string';
}

const faker = (category: string, method: string): PrimitiveValueConfig => ({
  mode: 'faker',
  fakerCategory: category,
  fakerMethod: method
});

const range = (type: SqlValueType, min: number, max: number, decimals: number) => ({
  mode: 'range' as const,
  numberRange: clampRange(type, { min, max, decimals })
});

/** The value config a type opens with; a json or array column has none. */
export function defaultValueConfig(
  type: SqlValueType,
  column: string,
  suggest?: FakerSuggestion
): PrimitiveValueConfig | undefined {
  switch (type.kind) {
    case 'integer':
      return range(type, 1, 10_000, 0);
    case 'decimal':
      return range(type, 0, 1_000, type.scale ?? 2);
    case 'float':
    case 'money':
      return range(type, 0, 1_000, 2);
    case 'interval':
      return range(type, 1, 30, 0);
    case 'boolean':
      return faker('datatype', 'boolean');
    case 'date':
    case 'timestamp':
    case 'time':
      return faker('date', 'past');
    case 'uuid':
      return faker('string', 'uuid');
    case 'inet':
    case 'cidr':
      return faker('internet', 'ipv4');
    case 'ipv6':
      return faker('internet', 'ipv6');
    case 'mac':
      return faker('internet', 'mac');
    case 'enum':
      return type.labels && type.labels.length > 0
        ? { mode: 'list', valueList: [...type.labels] }
        : faker('lorem', 'word');
    case 'text': {
      const named = suggest?.(column);
      return named ? faker(named.category, named.method) : faker('lorem', 'words');
    }
    case 'bytes':
      return faker('lorem', 'word');
    default:
      return undefined;
  }
}

/** A field node of `type`: a sub-tree for json, an array config for an array. */
function nodeOf(type: SqlValueType, column: string, suggest?: FakerSuggestion): FieldNode {
  const node: FieldNode = {
    id: `sql:${column}`,
    name: column,
    type: fieldTypeOf(type.kind),
    enabled: true,
    nullProbability: 0
  };
  if (type.kind === 'json') {
    node.children = [];
  } else if (type.kind === 'array' && type.element) {
    const element = type.element;
    const elementValueConfig = defaultValueConfig(element, column, suggest);
    node.arrayConfig = {
      minLength: 1,
      maxLength: 5,
      elementType: fieldTypeOf(element.kind),
      ...(elementValueConfig ? { elementValueConfig } : {}),
      ...(element.kind === 'json' ? { elementChildren: [] } : {})
    };
  } else {
    const valueConfig = defaultValueConfig(type, column, suggest);
    if (valueConfig) node.valueConfig = valueConfig;
  }
  return node;
}

/**
 * A column's first choice: off for refused, unsupported or defaulted columns; a parent row for a
 * foreign key; a count up for a unique or key integer.
 */
export function defaultGeneratorOf(
  column: SqlGenerateColumn,
  suggest?: FakerSuggestion
): SqlGenerateField {
  const node = nodeOf(column.value, column.name, suggest);
  if (column.unique) node.unique = true;
  node.enabled =
    column.refusal === null && column.value.kind !== 'unsupported' && !column.hasDefault;
  const source: SqlGenerateSource =
    column.foreignKey !== null
      ? 'parent'
      : (column.unique || column.inKey) && column.value.kind === 'integer'
        ? 'sequence'
        : 'value';
  return { column: column.name, source, node };
}

/** The default tree of a table, one field per column in table order. */
export function defaultFieldsOf(
  table: Pick<SqlGenerateTable, 'columns'>,
  suggest?: FakerSuggestion
): SqlGenerateField[] {
  return table.columns.map((column) => defaultGeneratorOf(column, suggest));
}

/** The first number a unique number column counts up from: its maximum plus 1, else 1. */
export function sequenceStart(column: Pick<SqlGenerateColumn, 'maximum'>): bigint {
  if (column.maximum === null) return 1n;
  const whole = column.maximum.split('.')[0] ?? '0';
  try {
    const max = BigInt(whole === '' || whole === '-' ? '0' : whole);
    return max < 0n ? 1n : max + 1n;
  } catch {
    return 1n;
  }
}

/** The characters a unique text needs: one of the value, `-<tag>-` and the row's number. */
export const uniqueTextLength = (count: number) =>
  1 + 1 + GENERATE_TAG_LENGTH + 1 + String(count).length;

/** A count up writes `start + row`, so its range is checked unique or not. */
function capacityProblem(
  column: SqlGenerateColumn,
  field: SqlGenerateField,
  count: number
): string | null {
  if (field.source === 'parent') return null;
  // The column's unique key, or the user's Unique on the field.
  const unique = column.unique || field.node.unique === true;
  const { value } = column;
  // The same rule as the generator's count up (`sqlRowGenerator.ts`).
  const counts = field.source === 'sequence' || (unique && NUMBER_KINDS.has(value.kind));
  if (counts && value.kind === 'integer' && value.max !== undefined) {
    const start = sequenceStart(column);
    if (start + BigInt(count) - 1n > BigInt(value.max)) {
      const text = unique ? uniqueRangeText : sequenceRangeText;
      return text(column.name, value.text, start.toString(), value.max);
    }
  }
  if (!unique) return null;
  if (value.kind === 'boolean' && count > 2) return uniqueBooleanText(column.name);
  if (value.kind === 'text' && value.length !== undefined && field.source === 'value') {
    const needed = uniqueTextLength(count);
    if (value.length < needed) return uniqueLengthText(column.name, value.length, needed, count);
  }
  return null;
}

/** The compound foreign key a Parent row column takes from, or null. */
export function compoundParentKeyOf(
  table: Pick<SqlGenerateTable, 'foreignKeys'>,
  column: Pick<SqlGenerateColumn, 'foreignKey'>,
  source: SqlGenerateSource
): SqlGenerateForeignKey | null {
  if (source !== 'parent' || column.foreignKey === null) return null;
  const key = table.foreignKeys.find((k) => k.name === column.foreignKey);
  return key !== undefined && key.columns.length > 1 ? key : null;
}

/** Why one turned-on field cannot generate, or null. */
function fieldProblem(
  table: SqlGenerateTable,
  column: SqlGenerateColumn,
  field: SqlGenerateField,
  count: number
): string | null {
  if (field.source === 'value' && column.value.kind === 'unsupported') {
    return unsupportedTypeText(column.name, column.type);
  }
  if (!column.nullable && field.node.nullProbability > 0) return notNullText(column.name);
  const compound = compoundParentKeyOf(table, column, field.source);
  if (compound !== null && field.node.nullProbability > 0) {
    return compoundParentNullText(compound.name);
  }
  if (field.source === 'sequence' && !NUMBER_KINDS.has(column.value.kind)) {
    return sequenceTypeText(column.name, column.type);
  }
  if (field.source === 'parent' && column.foreignKey === null) return noForeignKeyText(column.name);
  return capacityProblem(column, field, count);
}

/** Why a foreign key's fields cannot generate, or null: a part of the key, an empty parent. */
function foreignKeyProblem(
  table: SqlGenerateTable,
  key: SqlGenerateForeignKey,
  parentOf: ReadonlySet<string>
): string | null {
  const picked = key.columns.filter((name) => parentOf.has(name));
  if (picked.length === 0) return null;
  if (picked.length < key.columns.length) return foreignKeyPartText(key);
  if (key.refusal === null && key.sample.length > 0) return null;
  // MATCH SIMPLE: a NULL in the key passes, so a nullable key takes NULL.
  const nullable = key.columns.every(
    (name) => table.columns.find((column) => column.name === name)?.nullable === true
  );
  if (nullable) return null;
  return key.refusal ?? parentEmptyText(key);
}

/** Why the fields cannot generate `count` rows, or null. Asked by the window and the sidecar. */
export function generateProblem(
  table: SqlGenerateTable,
  fields: readonly SqlGenerateField[],
  count: number
): string | null {
  if (!Number.isInteger(count) || count < 1 || count > GENERATE_MAX_ROWS) {
    return GENERATE_COUNT_TEXT;
  }
  const on = fields.filter((field) => field.node.enabled);
  if (on.length === 0) return GENERATE_NO_COLUMN_TEXT;
  // Every column counts as nullable here: the required columns get generation's own text below.
  const mapped = mappingProblem(
    { columns: table.columns.map((column) => ({ ...column, nullable: true })), primaryKey: [] },
    on.map((field) => ({ field: field.column, column: field.column })),
    'insert'
  );
  if (mapped !== null) return mapped;
  const byName = new Map(table.columns.map((column) => [column.name, column]));
  for (const field of on) {
    const problem = fieldProblem(
      table,
      byName.get(field.column) as SqlGenerateColumn,
      field,
      count
    );
    if (problem !== null) return problem;
  }
  const onNames = new Set(on.map((field) => field.column));
  const missing = requiredColumns(table).filter((name) => !onNames.has(name));
  const blocked = missing.map((name) => byName.get(name) as SqlGenerateColumn);
  const notGenerated = blocked.find((column) => column.value.kind === 'unsupported');
  if (notGenerated) return unsupportedRequiredText(notGenerated.name, notGenerated.type);
  if (missing.length > 0) return generateRequiredText(missing);
  const parentOf = new Set(on.filter((f) => f.source === 'parent').map((f) => f.column));
  for (const name of parentOf) {
    const keys = table.foreignKeys.filter((key) => key.columns.includes(name));
    if (keys.length > 1) {
      return overlappingKeysText(
        name,
        keys.map((key) => key.name)
      );
    }
  }
  for (const key of table.foreignKeys) {
    const problem = foreignKeyProblem(table, key, parentOf);
    if (problem !== null) return problem;
  }
  return null;
}

/** What the review says with no refusal: the CHECK count, a foreign key that takes NULL. */
export function generateNotes(
  table: SqlGenerateTable,
  fields: readonly SqlGenerateField[]
): string[] {
  const notes: string[] = [];
  if (table.checkCount > 0) notes.push(checkNote(table.checkCount));
  const parentOf = new Set(
    fields.filter((f) => f.node.enabled && f.source === 'parent').map((f) => f.column)
  );
  for (const key of table.foreignKeys) {
    const picked = key.columns.every((name) => parentOf.has(name));
    // A NOT NULL key with no parent row is a refusal (`generateProblem`), not a NULL.
    const nullable = key.columns.every(
      (name) => table.columns.find((column) => column.name === name)?.nullable === true
    );
    if (picked && nullable && (key.refusal !== null || key.sample.length === 0)) {
      notes.push(parentNullNote(key));
    }
  }
  return notes;
}
