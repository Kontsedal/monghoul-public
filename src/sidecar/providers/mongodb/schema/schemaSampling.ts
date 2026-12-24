/**
 * Sample a collection and describe its documents, for the stored schema and the Map scan. Types
 * are real BSON names (`promoteValues: false`). `present` counts eligible parents, so an array
 * item field is not required by accident; values are tracked up to `MAX_TRACKED_VALUES`, and
 * `SCHEMA_PATH_LIMIT` bounds keys that are data.
 */

import type { SchemaField, SchemaValue } from '@shared/connectionTypes';
import { MAX_TRACKED_VALUES } from '@shared/schemaCuration';
import type { Collection } from 'mongodb';
import { bsonRoundTrip, bsonSize } from '../client/bsonTagKey';

/** New paths stop being followed at this many, the same limit `collectValueSample` uses. */
const SCHEMA_PATH_LIMIT = 2048;

/** A string longer than this is text rather than a category, so its path tracks no values. */
const MAX_VALUE_LENGTH = 200;

/** The types whose values the analyzer tracks. */
const VALUE_TYPES = new Set(['string', 'number', 'Int32', 'Double', 'Long']);

/** `_bsontype` spellings that differ from the name a schema shows. */
const BSON_TYPE_NAMES: Record<string, string> = {
  ObjectID: 'ObjectId',
  BSONRegExp: 'RegExp',
  BSONSymbol: 'Symbol'
};

/** By `_bsontype` on a class instance; a plain object never is one. Binary subtype 4 is `UUID`. */
export const getTypeName = (value: unknown): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'Date';
  if (value instanceof RegExp) return 'RegExp';
  const type = typeof value;
  if (type !== 'object') return type; // string, number, boolean, bigint
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return 'object';
  const bsonType = (value as { _bsontype?: unknown })._bsontype;
  if (typeof bsonType !== 'string') return 'object';
  if (bsonType === 'Binary' && (value as { sub_type?: number }).sub_type === 4) return 'UUID';
  return BSON_TYPE_NAMES[bsonType] ?? bsonType;
};

/** One object the walk looks inside, and the root document it came from. */
type Instance = { value: Record<string, unknown>; root: number };

type FieldAccumulator = {
  roots: Set<number>;
  present: number;
  typeCounts: Map<string, number>;
  emptyArrays: number;
  items: number;
  children: Instance[];
  /** Keyed by where it was seen, its type and its text. `null` once a value was long text. */
  values: Map<string, SchemaValue> | null;
  /** Set when a 51st distinct value arrived. The first 50 are kept, for an "always" field. */
  overflow: boolean;
};

/** The paths the walk may still add, shared by every level of one analysis. */
type PathBudget = { left: number; reached: boolean };

function bump(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function trackValue(field: FieldAccumulator, value: unknown, type: string, item: boolean): void {
  if (field.values === null || !VALUE_TYPES.has(type)) return;
  const text = typeof value === 'string' ? value : String(value);
  if (text.length > MAX_VALUE_LENGTH) {
    field.values = null;
    return;
  }
  const key = `${item ? 'i' : 's'}:${type}:${text}`;
  const known = field.values.get(key);
  if (known) {
    known.count += 1;
    return;
  }
  if (field.values.size >= MAX_TRACKED_VALUES) {
    field.overflow = true;
    return;
  }
  field.values.set(
    key,
    item ? { value: text, type, count: 1, item: true } : { value: text, type, count: 1 }
  );
}

/** Flatten nested arrays; only direct items give values. */
function walkItems(
  field: FieldAccumulator,
  items: unknown[],
  root: number,
  types: Set<string>,
  depth = 0
): void {
  for (const item of items) {
    const type = getTypeName(item);
    types.add(type);
    if (depth === 0) field.items += 1;
    if (type === 'object') field.children.push({ value: item as Record<string, unknown>, root });
    else if (type === 'array') walkItems(field, item as unknown[], root, new Set(), depth + 1);
    else if (depth === 0) trackValue(field, item, type, true);
  }
}

function byName(a: SchemaField, b: SchemaField): number {
  if (a.name === '_id') return -1;
  if (b.name === '_id') return 1;
  return a.name.localeCompare(b.name);
}

function analyzeLevel(instances: readonly Instance[], budget: PathBudget): SchemaField[] {
  const byKey = new Map<string, FieldAccumulator>();

  for (const { value: container, root } of instances) {
    for (const [key, value] of Object.entries(container)) {
      let field = byKey.get(key);
      if (!field) {
        if (budget.left <= 0) {
          budget.reached = true;
          continue;
        }
        budget.left -= 1;
        field = {
          roots: new Set(),
          present: 0,
          typeCounts: new Map(),
          emptyArrays: 0,
          items: 0,
          children: [],
          // `_id` is unique by definition, so its values are never a category.
          values: key === '_id' ? null : new Map(),
          overflow: false
        };
        byKey.set(key, field);
      }
      field.roots.add(root);
      field.present += 1;

      const type = getTypeName(value);
      if (type === 'array') {
        const items = value as unknown[];
        if (items.length === 0) {
          field.emptyArrays += 1;
          bump(field.typeCounts, 'array');
          continue;
        }
        const itemTypes = new Set<string>();
        walkItems(field, items, root, itemTypes);
        bump(field.typeCounts, `array<${[...itemTypes].sort().join('|')}>`);
        continue;
      }
      bump(field.typeCounts, type);
      if (type === 'object') field.children.push({ value: value as Record<string, unknown>, root });
      else trackValue(field, value, type, false);
    }
  }

  const fields: SchemaField[] = [];
  for (const [name, field] of byKey) {
    const typeCounts = Object.fromEntries(field.typeCounts);
    // Empty arrays next to arrays with items are the same field, not a second type.
    if (
      typeCounts['array'] !== undefined &&
      Object.keys(typeCounts).some((t) => t.startsWith('array<'))
    ) {
      delete typeCounts['array'];
    }
    const out: SchemaField = {
      name,
      types: Object.keys(typeCounts).sort(),
      count: field.roots.size,
      present: field.present,
      eligible: instances.length,
      typeCounts
    };
    if (field.emptyArrays > 0) out.emptyArrays = field.emptyArrays;
    if (field.items > 0) out.items = field.items;
    if (field.children.length > 0) out.nested = analyzeLevel(field.children, budget);
    // Long text gives no values at all. More than 50 distinct values keeps the first 50 with
    // `valuesOverflow`: the rules never offer them, and the projection drops them unless the
    // user set the field to "always" (`projectFields`).
    if (field.values !== null && field.values.size > 0) {
      out.values = [...field.values.values()].sort(
        (a, b) => b.count - a.count || a.value.localeCompare(b.value)
      );
      if (field.overflow) out.valuesOverflow = true;
    }
    fields.push(out);
  }
  return fields.sort(byName);
}

export type SchemaAnalysis = {
  fields: SchemaField[];
  /** Set when the walk stopped adding paths at `pathLimit`. */
  pathLimit?: number;
};

/** The fields of a set of sampled documents, with their types, counts and values. */
export function analyzeDocumentsWithLimit(
  documents: readonly unknown[],
  pathLimit = SCHEMA_PATH_LIMIT
): SchemaAnalysis {
  const roots: Instance[] = [];
  documents.forEach((doc, index) => {
    if (typeof doc === 'object' && doc !== null && !Array.isArray(doc)) {
      roots.push({ value: doc as Record<string, unknown>, root: index });
    }
  });
  const budget: PathBudget = { left: pathLimit, reached: false };
  const fields = analyzeLevel(roots, budget);
  return budget.reached ? { fields, pathLimit } : { fields };
}

/** The fields of a set of sampled documents. `analyzeDocumentsWithLimit` also says whether it stopped. */
export function analyzeDocuments(documents: readonly unknown[]): SchemaField[] {
  return analyzeDocumentsWithLimit(documents).fields;
}

/** A raw-sampled document promoted as the driver would by default. */
export function promoteDocument(document: unknown): unknown {
  if (typeof document !== 'object' || document === null) return document;
  return bsonRoundTrip(document as Record<string, unknown>);
}

export type SampleCollectionOptions = {
  /** Called after each document is read, with the count so far. */
  onDocument?: (count: number) => void;
  /**
   * Receives the function that stops the sample. The caller hands it to whatever cancels the
   * work, so a cancel closes the cursor rather than waiting for the next document.
   */
  setStop?: (stop: () => void) => void;
  /**
   * Stop reading once the documents read so far add up to this many BSON bytes. The document
   * that crosses the line is kept, so a sample is never empty because of this limit.
   */
  maxBytes?: number;
  /** The server-side time limit for the `$sample` command and its `getMore`s. */
  maxTimeMS?: number;
  /** Documents per batch. A small batch lets `maxBytes` stop the read sooner. */
  batchSize?: number;
  /**
   * False returns Int32, Double and Long as their BSON classes, which is what gives a schema
   * real type names. The driver's default, true, turns all three into a JS number.
   */
  promoteValues?: boolean;
};

export type CollectionSample = {
  documents: unknown[];
  /**
   * True once the stop function has run, also when it runs after the read ended. The documents
   * read before it are still here.
   */
  cancelled: boolean;
  /** The BSON size of the documents read. Measured only when `maxBytes` is set, else 0. */
  bytes: number;
  /** True when `maxBytes` ended the read before `sampleSize` documents arrived. */
  stoppedAtByteLimit: boolean;
};

/**
 * `$sample` streamed, so a cancel can close the cursor; the error that close causes is swallowed.
 */
export async function sampleCollection(
  collection: Collection,
  sampleSize: number,
  options: SampleCollectionOptions = {}
): Promise<CollectionSample> {
  const aggregateOptions: { maxTimeMS?: number; batchSize?: number; promoteValues?: boolean } = {};
  if (options.maxTimeMS !== undefined) aggregateOptions.maxTimeMS = options.maxTimeMS;
  if (options.batchSize !== undefined) aggregateOptions.batchSize = options.batchSize;
  if (options.promoteValues !== undefined) aggregateOptions.promoteValues = options.promoteValues;
  const cursor = collection.aggregate([{ $sample: { size: sampleSize } }], aggregateOptions);
  // One object for the whole read, so `cancelled` stays live: a stop that arrives after the read
  // ended still flips it, and a caller that checks it again later sees the cancel.
  const sample: CollectionSample = {
    documents: [],
    cancelled: false,
    bytes: 0,
    stoppedAtByteLimit: false
  };

  options.setStop?.(() => {
    sample.cancelled = true;
    cursor.close();
  });

  try {
    for await (const doc of cursor) {
      if (sample.cancelled) break;
      sample.documents.push(doc);
      options.onDocument?.(sample.documents.length);
      if (options.maxBytes !== undefined) {
        sample.bytes += bsonSize(doc);
        if (sample.bytes >= options.maxBytes && sample.documents.length < sampleSize) {
          sample.stoppedAtByteLimit = true;
          break;
        }
      }
    }
  } catch (error) {
    if (!sample.cancelled) throw error;
  }

  return sample;
}

/** What a sample shows about one path, for checking whether it references another collection. */
export type PathValueSample = {
  /** Dot notation. A path through an array reads like a query path: `items.productId`. */
  path: string;
  /** How many sampled documents hold the path at least once. */
  documents: number;
  /** How many values of each type the path holds, over every document and array element. */
  types: Record<string, number>;
  /** Distinct values that could be a reference, in the order they were first seen. */
  values: unknown[];
  /** True when the path runs through an array, so one document can hold many values. */
  inArray: boolean;
  /** The number of values the path holds in each document that has it, when `inArray`. */
  perDocument: number[];
  /** For a DBRef path, how many DBRefs name each collection. */
  dbRefCollections?: Record<string, number>;
};

export type ValueSampleOptions = {
  /** At most this many distinct values are kept for one path. */
  maxValuesPerPath?: number;
  /** Paths followed, `_id` always among them, to guard memory against keys that are data. */
  maxPaths?: number;
  /** A string longer than this is text, not a reference, and its value is not kept. */
  maxStringLength?: number;
  /** Called once, when a path is not followed because `maxPaths` paths already are. */
  onPathLimit?: () => void;
};

export const VALUE_SAMPLE_DEFAULTS = {
  maxValuesPerPath: 32,
  maxPaths: 2048,
  maxStringLength: 64
} as const;

/** Types whose values can be a reference to another document. */
const REFERENCE_TYPES = new Set([
  'ObjectId',
  'string',
  'number',
  'Int32',
  'Long',
  'UUID',
  'Binary'
]);

function valueKey(typeName: string, value: unknown): string | null {
  switch (typeName) {
    case 'ObjectId':
      return `oid:${(value as { toHexString(): string }).toHexString()}`;
    case 'string':
      return `str:${value as string}`;
    case 'number':
    case 'Int32':
    case 'Long':
      return `num:${String(value)}`;
    case 'UUID':
    case 'Binary': {
      const binary = value as { sub_type?: number; toString(encoding: string): string };
      return `bin:${binary.sub_type ?? 0}:${binary.toString('hex')}`;
    }
    default:
      return null;
  }
}

function isDbRef(value: unknown): value is { collection: string; oid: unknown } {
  return (value as object)?.constructor?.name === 'DBRef';
}

/**
 * Per path, candidate reference values; kept only for one scan step, so ObjectIds and UUIDs stay.
 */
export function collectValueSample(
  documents: unknown[],
  options: ValueSampleOptions = {}
): PathValueSample[] {
  const maxValues = options.maxValuesPerPath ?? VALUE_SAMPLE_DEFAULTS.maxValuesPerPath;
  const maxPaths = options.maxPaths ?? VALUE_SAMPLE_DEFAULTS.maxPaths;
  const maxStringLength = options.maxStringLength ?? VALUE_SAMPLE_DEFAULTS.maxStringLength;

  type Entry = PathValueSample & { keys: Set<string>; seenInDoc: number };
  const byPath = new Map<string, Entry>();
  let limitReported = false;

  const entryFor = (path: string, inArray: boolean): Entry | null => {
    let entry = byPath.get(path);
    if (!entry) {
      if (byPath.size >= maxPaths) {
        if (!limitReported) options.onPathLimit?.();
        limitReported = true;
        return null;
      }
      entry = {
        path,
        documents: 0,
        types: {},
        values: [],
        inArray,
        perDocument: [],
        keys: new Set(),
        seenInDoc: -1
      };
      byPath.set(path, entry);
    }
    if (inArray) entry.inArray = true;
    return entry;
  };

  const counts = new Map<string, number>();

  const visit = (value: unknown, path: string, inArray: boolean, docIndex: number) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, path, true, docIndex);
      return;
    }
    if (isDbRef(value)) {
      const entry = entryFor(path, inArray);
      if (!entry) return;
      record(entry, 'DBRef', value.oid, docIndex);
      entry.dbRefCollections ??= {};
      entry.dbRefCollections[value.collection] =
        (entry.dbRefCollections[value.collection] ?? 0) + 1;
      return;
    }
    const typeName = getTypeName(value);
    if (typeName === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        visit(child, path ? `${path}.${key}` : key, inArray, docIndex);
      }
      return;
    }
    const entry = entryFor(path, inArray);
    if (!entry) return;
    record(entry, typeName, value, docIndex);
  };

  const record = (entry: Entry, typeName: string, value: unknown, docIndex: number) => {
    entry.types[typeName] = (entry.types[typeName] ?? 0) + 1;
    if (entry.seenInDoc !== docIndex) {
      entry.seenInDoc = docIndex;
      entry.documents += 1;
    }
    counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1);
    const refType = typeName === 'DBRef' ? getTypeName(value) : typeName;
    if (!REFERENCE_TYPES.has(refType)) return;
    if (refType === 'string' && (value as string).length > maxStringLength) return;
    if (entry.values.length >= maxValues) return;
    const key = valueKey(refType, value);
    if (key === null || entry.keys.has(key)) return;
    entry.keys.add(key);
    entry.values.push(value);
  };

  documents.forEach((doc, docIndex) => {
    if (typeof doc !== 'object' || doc === null) return;
    counts.clear();
    // `_id` first, so the path budget can never crowd it out.
    const record_ = doc as Record<string, unknown>;
    if ('_id' in record_) visit(record_['_id'], '_id', false, docIndex);
    for (const [key, value] of Object.entries(record_)) {
      if (key === '_id') continue;
      visit(value, key, false, docIndex);
    }
    for (const [path, count] of counts) {
      const entry = byPath.get(path);
      if (entry?.inArray) entry.perDocument.push(count);
    }
  });

  return Array.from(byPath.values()).map(({ keys: _keys, seenInDoc: _seen, ...entry }) => entry);
}
