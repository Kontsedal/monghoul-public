/**
 * The options documents the driver's collection methods accept: one table, three consumers. The
 * sandbox reads `find`'s keys to tell an options bag from a pasted mongosh projection (which it
 * refuses), the completion offers them in the second argument, and the hand-written `.d.ts`
 * declares them as interfaces (`mongoDriverOptions.client.test.ts` keeps the two in step). The sets are
 * the driver's, not the shell's: `dbProxy.ts` rejects `find(filter, projection)` with a message
 * naming the two spellings that work.
 */

export interface DriverOption {
  name: string;
  /** The declared type, as the `.d.ts` writes it — what the completion list shows on the right. */
  detail: string;
  documentation: string;
}

const COLLATION: DriverOption = {
  name: 'collation',
  detail: 'Collation',
  documentation: 'Language-specific rules for string comparison — locale, case and accent.'
};
const HINT: DriverOption = {
  name: 'hint',
  detail: 'string | { [key: string]: 1 | -1 }',
  documentation: 'Forces a specific index, by name or by key pattern.'
};
const WRITE_CONCERN: DriverOption = {
  name: 'writeConcern',
  detail: 'WriteConcern',
  documentation: 'How many members must acknowledge the write before it is reported as done.'
};
const LET: DriverOption = {
  name: 'let',
  detail: '{ [key: string]: any }',
  documentation: 'Variables usable in the operation, referenced as `$$name`.'
};
const MAX_TIME_MS: DriverOption = {
  name: 'maxTimeMS',
  detail: 'number',
  documentation: 'Server-side time limit in milliseconds. The operation is killed when it expires.'
};
const COMMENT: DriverOption = {
  name: 'comment',
  detail: 'string',
  documentation: 'A comment attached to the operation, visible in the profiler and in logs.'
};
const READ_CONCERN: DriverOption = {
  name: 'readConcern',
  detail: 'ReadConcern',
  documentation: 'How up to date and how durable the data read has to be.'
};
const PROJECTION: DriverOption = {
  name: 'projection',
  detail: '{ [field: string]: 0 | 1 | expression }',
  documentation:
    'Which fields to return. `1` includes, `0` excludes, and since 4.4 a value may be a computed expression. This is where a projection goes: `find(filter, { name: 1 })` is shell syntax and does nothing here.'
};
const SORT: DriverOption = {
  name: 'sort',
  detail: '{ [field: string]: 1 | -1 }',
  documentation: 'Sort order — `1` ascending, `-1` descending.'
};
const UPSERT: DriverOption = {
  name: 'upsert',
  detail: 'boolean',
  documentation: 'Insert a new document when the filter matches nothing.'
};
const ARRAY_FILTERS: DriverOption = {
  name: 'arrayFilters',
  detail: '{ [key: string]: any }[]',
  documentation:
    'Which array elements a `$[<identifier>]` positional update applies to. Each element is a query predicate over the identifier.'
};

/** `find(filter, options)` and `findOne(filter, options)`. */
export const FIND_OPTIONS: readonly DriverOption[] = [
  PROJECTION,
  SORT,
  { name: 'limit', detail: 'number', documentation: 'Maximum number of documents to return.' },
  {
    name: 'skip',
    detail: 'number',
    documentation: 'Number of documents to skip before returning.'
  },
  HINT,
  MAX_TIME_MS,
  READ_CONCERN,
  COLLATION,
  {
    name: 'allowDiskUse',
    detail: 'boolean',
    documentation: 'Let a large sort spill to disk instead of failing on the 100 MB memory limit.'
  },
  {
    name: 'noCursorTimeout',
    detail: 'boolean',
    documentation: 'Keep the cursor open past the usual ten minutes of inactivity.'
  },
  {
    name: 'batchSize',
    detail: 'number',
    documentation: 'How many documents the server returns per batch.'
  },
  {
    name: 'returnKey',
    detail: 'boolean',
    documentation: 'Return only the index keys, not the documents themselves.'
  },
  {
    name: 'showRecordId',
    detail: 'boolean',
    documentation: 'Add each document’s internal `$recordId` to the result.'
  },
  { name: 'min', detail: 'any', documentation: 'Inclusive lower index bound for the scan.' },
  { name: 'max', detail: 'any', documentation: 'Exclusive upper index bound for the scan.' },
  COMMENT,
  LET
];

/** `aggregate(pipeline, options)`. */
export const AGGREGATE_OPTIONS: readonly DriverOption[] = [
  {
    name: 'allowDiskUse',
    detail: 'boolean',
    documentation: 'Let stages spill to disk instead of failing on the 100 MB memory limit.'
  },
  {
    name: 'batchSize',
    detail: 'number',
    documentation: 'How many documents the server returns per batch.'
  },
  MAX_TIME_MS,
  READ_CONCERN,
  COLLATION,
  HINT,
  COMMENT,
  LET
];

/** `updateOne`, `updateMany` and `replaceOne`. */
export const UPDATE_OPTIONS: readonly DriverOption[] = [
  UPSERT,
  ARRAY_FILTERS,
  COLLATION,
  HINT,
  WRITE_CONCERN,
  LET
];

/** `deleteOne` and `deleteMany`. */
export const DELETE_OPTIONS: readonly DriverOption[] = [COLLATION, HINT, WRITE_CONCERN, LET];

/** `insertOne` and `insertMany`. */
export const INSERT_OPTIONS: readonly DriverOption[] = [
  WRITE_CONCERN,
  {
    name: 'ordered',
    detail: 'boolean',
    documentation: 'Stop at the first failure (`true`) or attempt every document (`false`).'
  }
];

/** `findOneAndUpdate`, `findOneAndReplace` and `findOneAndDelete`. */
export const FIND_AND_MODIFY_OPTIONS: readonly DriverOption[] = [
  PROJECTION,
  SORT,
  UPSERT,
  {
    name: 'returnDocument',
    detail: "'before' | 'after'",
    documentation: 'Whether the returned document is the one before or after the modification.'
  },
  COLLATION,
  ARRAY_FILTERS,
  HINT,
  MAX_TIME_MS,
  LET
];

/**
 * Which set an options document belongs to, by the method that owns it.
 *
 * `null` for a method with no table here — the caller offers nothing rather than guessing, which
 * is the same rule the position resolver applies to every other slot it cannot identify.
 */
export function driverOptionsFor(
  method: string | null | undefined
): readonly DriverOption[] | null {
  if (method == null) return null;
  return OPTIONS_BY_METHOD.get(method) ?? null;
}

const OPTIONS_BY_METHOD = new Map<string, readonly DriverOption[]>([
  ['find', FIND_OPTIONS],
  ['findOne', FIND_OPTIONS],
  ['aggregate', AGGREGATE_OPTIONS],
  ['updateOne', UPDATE_OPTIONS],
  ['updateMany', UPDATE_OPTIONS],
  ['replaceOne', UPDATE_OPTIONS],
  ['deleteOne', DELETE_OPTIONS],
  ['deleteMany', DELETE_OPTIONS],
  ['insertOne', INSERT_OPTIONS],
  ['insertMany', INSERT_OPTIONS],
  ['findOneAndUpdate', FIND_AND_MODIFY_OPTIONS],
  ['findOneAndReplace', FIND_AND_MODIFY_OPTIONS],
  ['findOneAndDelete', FIND_AND_MODIFY_OPTIONS]
]);

/**
 * The names `find` / `findOne` accept, for the sandbox's shell-projection check.
 *
 * That check only has to be right in one direction — an option missing from the list risks a
 * genuine options bag being read as a projection — so it carries the extra keys the driver accepts
 * that nobody would ever want completed: transport and BSON plumbing.
 */
export const FIND_OPTION_NAMES: ReadonlySet<string> = new Set([
  ...FIND_OPTIONS.map((o) => o.name),
  'maxAwaitTimeMS',
  'readPreference',
  'writeConcern',
  'session',
  'signal',
  'timeoutMS',
  'allowPartialResults',
  'tailable',
  'awaitData',
  'oplogReplay',
  'explain',
  'ignoreUndefined',
  'bsonRegExp',
  'promoteValues',
  'promoteBuffers',
  'promoteLongs',
  'raw',
  'enableUtf8Validation'
]);
