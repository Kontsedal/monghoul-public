/**
 * Schema-driven TypeScript type generation for Monaco's IntelliSense.
 *
 * Given the schemas the sidecar infers from document samples, this module
 * emits `<Name>Doc` / `<Name>Filter` / `<Name>Collection` interfaces plus a
 * `declare const db` with per-collection overloads, so `db.collection('users')`
 * resolves to the concrete collection interface and `find()` takes a typed
 * filter.
 *
 * The output is a single `.d.ts` string that `queryEditor.tsx` registers with
 * Monaco's `addExtraLib`.
 */
import { isKnownSparse } from '@shared/schemaSummary';
import type { SchemaField } from '@shared/types';
import { aggregateSignature } from './pipelineTypes';
import type { DbSchema } from './types';

// A module-level cache keyed by a signature of the schema set, so twelve open tabs do not generate
// the same types twelve times. The key is derived here, next to the generator, from everything it
// reads (`sampleSize`, every field's `count` and the whole `nested` tree): a key of top-level names
// would keep stale types after a re-analysis.
//
// The unset key is `null`, not `''`: every editor mounts with an empty schema set, and an empty
// string registered as `schema-types.d.ts` would report "Cannot find name 'db'".
// `generateSchemaTypes([])` emits a valid untyped `db`.

let cachedSchemaTypesKey: string | null = null;
let cachedSchemaTypesValue = '';

/**
 * Everything `generateSchemaTypes` can see, and nothing else: recursive for nested shapes, with
 * `count`, `present`, `eligible` and `sampleSize` because they decide optionality. `enumValues`,
 * `indexes` and `analyzedAt` are left out, because the generator never reads them. Structured, then
 * stringified once, because a field name may contain any delimiter.
 */
const fieldsSignature = (fields: SchemaField[]): unknown[] =>
  fields.map((f) => [
    f.name,
    f.types,
    f.count,
    f.present ?? null,
    f.eligible ?? null,
    f.nested?.length ? fieldsSignature(f.nested) : 0
  ]);

const schemaSetSignature = (dbSchemas: DbSchema[]): string =>
  JSON.stringify(
    dbSchemas.map((s) => [s.collectionName, s.schema.sampleSize, fieldsSignature(s.schema.fields)])
  );

export function hasCachedSchemaTypes(): boolean {
  return cachedSchemaTypesKey !== null;
}

export function getCachedSchemaTypes(dbSchemas: DbSchema[]): string {
  const key = schemaSetSignature(dbSchemas);
  if (key === cachedSchemaTypesKey) return cachedSchemaTypesValue;
  cachedSchemaTypesKey = key;
  cachedSchemaTypesValue = generateSchemaTypes(dbSchemas);
  return cachedSchemaTypesValue;
}

// Type mapping

const schemaTypeToTsType = (type: string | { type?: string }): string => {
  // Handle case where type might be an object (from old cached schema data)
  if (typeof type === 'object' && type !== null) {
    type = type.type || 'any';
  }

  // Ensure type is a string
  if (typeof type !== 'string') {
    return 'any';
  }

  // Handle array types like "array<string|number>"
  if (type.startsWith('array<')) {
    const innerTypes = type.slice(6, -1);
    const tsInnerTypes = innerTypes.split('|').map(schemaTypeToTsType).join(' | ');
    return `(${tsInnerTypes})[]`;
  }

  switch (type) {
    case 'string':
      return 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'undefined':
      return 'undefined';
    case 'ObjectId':
      return 'ObjectId';
    case 'Date':
      return 'Date';
    case 'Long':
    case 'Int32':
    case 'Double':
    case 'Decimal128':
      return 'number';
    case 'Binary':
      return 'Binary';
    case 'Timestamp':
      return 'Timestamp';
    case 'UUID':
      // Runtime returns a BSON UUID (Binary subType 4) from queries, not a
      // plain string — map to the declared UUID type so `doc.uid.` hovers
      // show `toHexString` / `toBinary` instead of `String.prototype`.
      return 'UUID';
    case 'object':
      return 'object';
    default:
      return 'any';
  }
};

// Identifier helpers

const toValidInterfaceName = (name: string): string => {
  let result = name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');
  result = result
    .split('_')
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : ''))
    .join('');
  return `${result}Doc`;
};

const needsQuotes = (name: string): boolean => {
  return !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name);
};

const formatFieldName = (name: string): string => {
  return needsQuotes(name) ? `"${name}"` : name;
};

// Interface generation

/**
 * A field's TypeScript type, walking its nested fields to any depth.
 *
 * A field that is an object in some documents and something else in others gets both: the shape
 * of the object and the other types, joined: with the shape alone, a field of
 * `['null', 'object']` would type as never null.
 */
const fieldTsType = (field: SchemaField, sampleSize: number, indent: string): string | null => {
  if (!field.nested || field.nested.length === 0) {
    const types = field.types.map(schemaTypeToTsType).filter(Boolean);
    return types.length > 0 ? [...new Set(types)].join(' | ') : null;
  }
  const shape = [
    '{',
    ...memberLines(field.nested, field, sampleSize, `${indent}  `),
    `${indent}  }`
  ].join('\n');
  // Shapes first, so `{ … } | null` reads as the object it mostly is.
  const shapes = new Set<string>();
  const parts = new Set<string>();
  for (const type of field.types) {
    if (type === 'object') {
      shapes.add(shape);
    } else if (type.startsWith('array<')) {
      const items = [
        ...new Set(
          type
            .slice(6, -1)
            .split('|')
            .map((item) => (item === 'object' ? shape : schemaTypeToTsType(item)))
        )
      ];
      shapes.add(items.length === 1 ? `${items[0]}[]` : `(${items.join(' | ')})[]`);
    } else {
      const ts = schemaTypeToTsType(type);
      if (ts) parts.add(ts);
    }
  }
  const all = [...shapes, ...parts];
  return all.length > 0 ? all.join(' | ') : shape;
};

/**
 * One line per field. A field is optional when some parent instance lacks it: `present` of
 * `eligible` on a v2 schema, so a field under an array is optional when some ITEM lacks it.
 */
const memberLines = (
  fields: SchemaField[],
  parent: SchemaField | undefined,
  sampleSize: number,
  indent: string
): string[] => {
  const lines: string[] = [];
  for (const field of fields) {
    if (!field?.name || !Array.isArray(field.types) || field.types.length === 0) continue;
    const type = fieldTsType(field, sampleSize, indent);
    if (!type) continue;
    const optionalMark = isKnownSparse(field, parent, sampleSize) ? '?' : '';
    lines.push(`${indent}  ${formatFieldName(field.name)}${optionalMark}: ${type};`);
  }
  return lines;
};

const generateInterface = (
  name: string,
  fields: SchemaField[],
  sampleSize: number,
  indent = ''
): string => {
  const lines: string[] = [`${indent}interface ${name} {`];
  lines.push(...memberLines(fields, undefined, sampleSize, indent));
  // MongoDB is schemaless — allow additional keys beyond the sampled shape.
  lines.push(`  ${indent}[key: string]: any;`);
  lines.push(`${indent}}`);
  return lines.join('\n');
};

const collectFieldPaths = (
  fields: SchemaField[],
  prefix = ''
): { path: string; types: string[] }[] => {
  const result: { path: string; types: string[] }[] = [];
  for (const field of fields) {
    if (!field?.name || !Array.isArray(field.types)) continue;
    const fullPath = prefix ? `${prefix}.${field.name}` : field.name;
    const types = field.types.map(schemaTypeToTsType).filter(Boolean);
    if (types.length > 0) result.push({ path: fullPath, types });
    if (field.nested && Array.isArray(field.nested) && field.nested.length > 0) {
      result.push(...collectFieldPaths(field.nested, fullPath));
    }
  }
  return result;
};

const generateFilterType = (baseName: string, fields: SchemaField[]): string => {
  const lines: string[] = [];
  lines.push(`interface ${baseName}Filter {`);

  for (const { path, types } of collectFieldPaths(fields)) {
    if (!path || !types || types.length === 0) continue;
    const fieldName = path.includes('.') || needsQuotes(path) ? `"${path}"` : path;
    const typeUnion = types.join(' | ');
    // RegExp: MongoDB allows { field: /pattern/ } as shorthand for $regex.
    // null: MongoDB allows { field: null } to match null or missing fields.
    lines.push(
      `  ${fieldName}?: ${typeUnion} | RegExp | null | { $eq?: ${typeUnion}; $ne?: ${typeUnion}; $gt?: ${typeUnion}; $gte?: ${typeUnion}; $lt?: ${typeUnion}; $lte?: ${typeUnion}; $in?: (${typeUnion})[]; $nin?: (${typeUnion})[]; $exists?: boolean | number; $type?: number | string; $regex?: RegExp | string; $options?: string; $not?: any; $mod?: [number, number]; $all?: any[]; $elemMatch?: any; $size?: number; };`
    );
  }

  lines.push(`  $and?: ${baseName}Filter[];`);
  lines.push(`  $or?: ${baseName}Filter[];`);
  lines.push(`  $nor?: ${baseName}Filter[];`);
  lines.push(
    `  $text?: { $search: string; $language?: string; $caseSensitive?: boolean; $diacriticSensitive?: boolean };`
  );
  lines.push(`  $where?: string | Function;`);
  lines.push(`  $expr?: any;`);
  lines.push(`  $comment?: string;`);
  lines.push(`  [key: string]: any;`);
  lines.push('}');
  return lines.join('\n');
};

const generateTypedCollection = (
  baseName: string,
  docInterface: string,
  filterInterface: string
): string => {
  return `interface ${baseName}Collection {
  find<const O extends FindOptions<${docInterface}> = FindOptions<${docInterface}>>(filter?: ${filterInterface}, options?: O): Cursor<ProjectedDoc<${docInterface}, ProjectionOf<O>>>;
  findOne<const O extends FindOptions<${docInterface}> = FindOptions<${docInterface}>>(filter?: ${filterInterface}, options?: O): Promise<ProjectedDoc<${docInterface}, ProjectionOf<O>> | null>;
  insertOne(doc: OptionalId<${docInterface}>, options?: InsertOptions): Promise<InsertOneResult>;
  insertMany(docs: OptionalId<${docInterface}>[], options?: InsertOptions): Promise<InsertManyResult>;
  updateOne(filter: ${filterInterface}, update: UpdateFilter<${docInterface}> | any[], options?: UpdateOptions): Promise<UpdateResult>;
  updateMany(filter: ${filterInterface}, update: UpdateFilter<${docInterface}> | any[], options?: UpdateOptions): Promise<UpdateResult>;
  replaceOne(filter: ${filterInterface}, replacement: ${docInterface}, options?: UpdateOptions): Promise<UpdateResult>;
  deleteOne(filter: ${filterInterface}, options?: DeleteOptions): Promise<DeleteResult>;
  deleteMany(filter: ${filterInterface}, options?: DeleteOptions): Promise<DeleteResult>;
  findOneAndUpdate<const O extends FindOneAndModifyOptions<${docInterface}> = FindOneAndModifyOptions<${docInterface}>>(filter: ${filterInterface}, update: UpdateFilter<${docInterface}> | any[], options?: O): Promise<ProjectedDoc<${docInterface}, ProjectionOf<O>> | null>;
  findOneAndReplace<const O extends FindOneAndModifyOptions<${docInterface}> = FindOneAndModifyOptions<${docInterface}>>(filter: ${filterInterface}, replacement: ${docInterface}, options?: O): Promise<ProjectedDoc<${docInterface}, ProjectionOf<O>> | null>;
  findOneAndDelete<const O extends FindOneAndModifyOptions<${docInterface}> = FindOneAndModifyOptions<${docInterface}>>(filter: ${filterInterface}, options?: O): Promise<ProjectedDoc<${docInterface}, ProjectionOf<O>> | null>;
  countDocuments(filter?: ${filterInterface}, options?: { limit?: number; skip?: number; hint?: any; maxTimeMS?: number; collation?: Collation }): Promise<number>;
  estimatedDocumentCount(options?: { maxTimeMS?: number }): Promise<number>;
  distinct<K extends keyof ${docInterface}>(field: K, filter?: ${filterInterface}, options?: { collation?: Collation; maxTimeMS?: number }): Promise<${docInterface}[K][]>;
  distinct(field: string, filter?: ${filterInterface}, options?: { collation?: Collation; maxTimeMS?: number }): Promise<any[]>;
  ${aggregateSignature(docInterface)}
  bulkWrite(operations: BulkWriteOperation<${docInterface}>[], options?: { ordered?: boolean; writeConcern?: WriteConcern }): Promise<BulkWriteResult>;
  createIndex(indexSpec: { [key: string]: 1 | -1 | '2d' | '2dsphere' | 'text' | 'hashed' }, options?: Omit<IndexSpecification, 'key'>): Promise<string>;
  createIndexes(indexSpecs: IndexSpecification[]): Promise<string[]>;
  dropIndex(indexName: string): Promise<any>;
  dropIndexes(): Promise<any>;
  listIndexes(): ListIndexesCursor;
  indexes(): Promise<IndexSpecification[]>;
  indexExists(indexes: string | string[]): Promise<boolean>;
  drop(): Promise<boolean>;
  rename(newName: string, options?: { dropTarget?: boolean }): Promise<Collection<${docInterface}>>;
  isCapped(): Promise<boolean>;
  watch<C = ${docInterface}>(pipeline?: PipelineStage[], options?: { fullDocument?: 'default' | 'updateLookup' | 'whenAvailable' | 'required'; maxAwaitTimeMS?: number; batchSize?: number; collation?: Collation }): ChangeStream<C>;
  initializeOrderedBulkOp(): any;
  initializeUnorderedBulkOp(): any;
}`;
};

// The shell's `db.<collection>` shorthand

/**
 * Names `db.<name>` does not resolve to a collection at runtime. The sandbox's `db` Proxy falls
 * through to `db.collection(prop)` only for a property the driver's `Db` lacks
 * (`sidecar/providers/mongodb/script/dbProxy/dbProxy.ts`), so a collection named like a driver member (`stats`,
 * `admin`) needs `db.collection('stats')`, as in mongosh. A hand-kept copy of that rule; drift
 * costs one typing either way.
 */
const NOT_A_SHORTHAND_COLLECTION = new Set([
  // Promise keys, so `await db` cannot be mistaken for a thenable (NEVER_A_COLLECTION).
  'then',
  'catch',
  'finally',
  // The driver's own `Db` surface, which `Reflect.get` finds first.
  'admin',
  'aggregate',
  'bsonOptions',
  'collection',
  'collections',
  'command',
  'createCollection',
  'createIndex',
  'databaseName',
  'dropCollection',
  'dropDatabase',
  'indexInformation',
  'listCollections',
  'namespace',
  'options',
  'profilingLevel',
  'readConcern',
  'readPreference',
  'removeUser',
  'renameCollection',
  'runCursorCommand',
  'secondaryOk',
  'setProfilingLevel',
  'stats',
  'timeoutMS',
  'watch',
  'writeConcern',
  // `Object.prototype`, which `Reflect.get` also finds.
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
  // The shell helpers this declaration adds on top of the driver's.
  'adminCommand',
  'getCollection',
  'getCollectionInfos',
  'getCollectionNames',
  'getName',
  'getSiblingDB',
  'runCommand',
  'version'
]);

/** Writable as `db.name` rather than only as `db["name"]`. */
const isIdentifier = (name: string): boolean => /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name);

// Top-level entry

const generateSchemaTypes = (schemas: DbSchema[]): string => {
  const lines: string[] = [];
  const collectionOverloads: string[] = [];
  const shorthandProperties: string[] = [];

  for (const { collectionName, schema } of schemas) {
    const baseName = toValidInterfaceName(collectionName).replace(/Doc$/, '');
    const docInterface = `${baseName}Doc`;
    const filterInterface = `${baseName}Filter`;
    const collectionInterface = `${baseName}Collection`;

    lines.push(generateInterface(docInterface, schema.fields, schema.sampleSize));
    lines.push('');
    lines.push(generateFilterType(baseName, schema.fields));
    lines.push('');
    lines.push(generateTypedCollection(baseName, docInterface, filterInterface));
    lines.push('');

    const escapedName = collectionName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    collectionOverloads.push(`  collection(name: "${escapedName}"): ${collectionInterface}; `);
    if (!NOT_A_SHORTHAND_COLLECTION.has(collectionName)) {
      const key = isIdentifier(collectionName) ? collectionName : `"${escapedName}"`;
      shorthandProperties.push(`  ${key}: ${collectionInterface};`);
    }
  }

  // The shorthand's fallback arm, and the reason `db` is an intersection rather than one object
  // literal: an index signature in a literal has to cover every member of that literal, and
  // `collection()` is not a `Collection`. Splitting it off lets the declared members keep their
  // own types while an unlisted name — a collection created by the query itself, or one the
  // schema sample never reached — still resolves instead of erroring.
  lines.push('interface DbCollectionShorthand {');
  lines.push('  [collectionName: string]: Collection<any>;');
  lines.push('}');
  lines.push('');
  lines.push('declare const db: {');
  for (const overload of collectionOverloads) lines.push(overload);
  lines.push('  collection<T = any>(name: string): Collection<T>;');
  // ── The mongo-shell helpers, implemented by `sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts` ──────────────
  // Every one of these is asynchronous here even where mongosh answers synchronously: the shell
  // blocks on the round-trip and a sandbox cannot, so the declaration says `Promise` and the
  // user writes `await`. Declaring the shell's sync shape would type-check code that then hands
  // back a pending promise, which is the same class of lie this block was written to end.
  lines.push('  getCollection<T = any>(name: string): Collection<T>;');
  lines.push('  getSiblingDB(name: string): typeof db;');
  lines.push('  getCollectionNames(): Promise<string[]>;');
  lines.push('  getCollectionInfos(filter?: any): Promise<any[]>;');
  lines.push('  runCommand(command: any): Promise<any>;');
  lines.push('  adminCommand(command: any): Promise<any>;');
  lines.push('  version(): Promise<string>;');
  lines.push('  getName(): string;');
  // ── The driver's own `Db`, which the sandbox injects unchanged ─────────────────────────────
  // Undeclared, these fell through `DbCollectionShorthand`'s index signature and typed as a
  // Collection, so Monaco marked `db.command({ ping: 1 })` — code that runs — as not callable.
  lines.push(
    '  admin(): { command(command: any, options?: any): Promise<any> } & Record<string, any>;'
  );
  // A DATABASE-level pipeline has no source collection, so the fold starts from `any` rather than
  // a document type: `$documents` or `$currentOp` supplies its own input. It still narrows at a
  // `$group` or a `$project`, which is where the shape becomes knowable again.
  lines.push(`  ${aggregateSignature('any')}`);
  lines.push('  collections(): Promise<Collection<any>[]>;');
  lines.push('  command(command: any, options?: any): Promise<any>;');
  lines.push('  runCursorCommand(command: any, options?: any): Cursor<any>;');
  lines.push('  createCollection<T = any>(name: string, options?: any): Promise<Collection<T>>;');
  lines.push('  dropCollection(name: string, options?: any): Promise<boolean>;');
  lines.push('  dropDatabase(options?: any): Promise<boolean>;');
  lines.push(
    '  renameCollection<T = any>(from: string, to: string, options?: { dropTarget?: boolean }): Promise<Collection<T>>;'
  );
  lines.push(
    '  createIndex(collectionName: string, indexSpec: any, options?: any): Promise<string>;'
  );
  lines.push('  indexInformation(name: string, options?: { full?: boolean }): Promise<any>;');
  lines.push(
    '  listCollections(filter?: any, options?: { nameOnly?: boolean }): ListCollectionsCursor;'
  );
  lines.push('  profilingLevel(): Promise<string>;');
  lines.push('  setProfilingLevel(level: "off" | "slow_only" | "all"): Promise<string>;');
  lines.push('  removeUser(username: string): Promise<boolean>;');
  lines.push('  stats(options?: { scale?: number }): Promise<any>;');
  lines.push('  watch<C = any>(pipeline?: PipelineStage[], options?: any): ChangeStream<C>;');
  lines.push('  readonly databaseName: string;');
  lines.push('  readonly namespace: string;');
  // `db.orders` — the mongo shell's collection shorthand. Emitted per collection so it carries
  // the sampled document type, not just `Collection<any>`; `dbProxy`'s `get` trap is what makes
  // it work at runtime.
  for (const shorthand of shorthandProperties) lines.push(shorthand);
  lines.push('} & DbCollectionShorthand;');

  return lines.join('\n');
};
