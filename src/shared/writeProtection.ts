/** The MongoDB operations that change data, as patterns over query text. */
const DESTRUCTIVE_OPERATIONS = [
  // Delete operations
  { pattern: /\.deleteOne\s*\(/, label: 'deleteOne' },
  { pattern: /\.deleteMany\s*\(/, label: 'deleteMany' },
  { pattern: /\.remove\s*\(/, label: 'remove' },
  { pattern: /\.findOneAndDelete\s*\(/, label: 'findOneAndDelete' },
  // Update operations
  { pattern: /\.updateOne\s*\(/, label: 'updateOne' },
  { pattern: /\.updateMany\s*\(/, label: 'updateMany' },
  { pattern: /\.replaceOne\s*\(/, label: 'replaceOne' },
  { pattern: /\.findOneAndUpdate\s*\(/, label: 'findOneAndUpdate' },
  { pattern: /\.findOneAndReplace\s*\(/, label: 'findOneAndReplace' },
  // Insert operations
  { pattern: /\.insertOne\s*\(/, label: 'insertOne' },
  { pattern: /\.insertMany\s*\(/, label: 'insertMany' },
  // Drop operations
  { pattern: /\.drop\s*\(\s*\)/, label: 'drop' },
  { pattern: /\.dropDatabase\s*\(/, label: 'dropDatabase' },
  { pattern: /\.dropIndex\s*\(/, label: 'dropIndex' },
  { pattern: /\.dropIndexes\s*\(/, label: 'dropIndexes' },
  // Bulk operations
  { pattern: /\.bulkWrite\s*\(/, label: 'bulkWrite' },
  // Aggregation with $out or $merge
  { pattern: /['"]\$out['"]/, label: '$out (aggregation)' },
  { pattern: /\$out\s*:/, label: '$out (aggregation)' },
  { pattern: /['"]\$merge['"]/, label: '$merge (aggregation)' },
  { pattern: /\$merge\s*:/, label: '$merge (aggregation)' },
  // Index operations
  { pattern: /\.createIndex\s*\(/, label: 'createIndex' },
  { pattern: /\.createIndexes\s*\(/, label: 'createIndexes' },
  // Rename
  { pattern: /\.renameCollection\s*\(/, label: 'renameCollection' },
  { pattern: /\.rename\s*\(/, label: 'rename' },
  // Database methods the driver guard refuses too. Listed here so the confirm can name them,
  // instead of a protected run ending in the guard's refusal.
  { pattern: /\.dropCollection\s*\(/, label: 'dropCollection' },
  { pattern: /\.createCollection\s*\(/, label: 'createCollection' },
  { pattern: /\.removeUser\s*\(/, label: 'removeUser' },
  { pattern: /\.setProfilingLevel\s*\(/, label: 'setProfilingLevel' }
];

/** The deduplicated labels of the destructive operations in MongoDB query code. */
export function detectDestructiveOperations(code: string): string[] {
  const found = new Set<string>();
  for (const op of DESTRUCTIVE_OPERATIONS) {
    if (op.pattern.test(code)) {
      found.add(op.label);
    }
  }
  return [...found];
}

/** The collection names code reaches through `db.collection('name')` calls. */
function extractCollectionNames(code: string): string[] {
  const names = new Set<string>();
  const matches = code.matchAll(/\.collection\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g);
  for (const match of matches) {
    names.add(match[1]!);
  }
  return [...names];
}

export interface WriteProtectionInput {
  enabled?: boolean;
  protectedDatabases?: string[];
  protectedCollections?: string[];
}

/**
 * The destructive operations in `code` that need a write-protection confirm, or none when the
 * query needs no confirm.
 *
 * Protection triggers when both lists are empty (protect everything), when the database is in
 * `protectedDatabases`, or when a collection used in the code is in `protectedCollections`. One
 * match is enough.
 */
export function checkWriteProtection(
  writeProtection: WriteProtectionInput | undefined,
  dbName: string,
  code: string
): string[] {
  if (!writeProtection?.enabled) return [];

  const hasSpecificDbs =
    writeProtection.protectedDatabases && writeProtection.protectedDatabases.length > 0;
  const hasSpecificColls =
    writeProtection.protectedCollections && writeProtection.protectedCollections.length > 0;

  // No specific items: protect everything.
  if (!hasSpecificDbs && !hasSpecificColls) {
    return detectDestructiveOperations(code);
  }

  const dbMatch = hasSpecificDbs && writeProtection.protectedDatabases!.includes(dbName);

  let collMatch = false;
  if (hasSpecificColls) {
    const usedCollections = extractCollectionNames(code);
    collMatch = usedCollections.some((name) =>
      writeProtection.protectedCollections!.includes(name)
    );
  }

  if (!dbMatch && !collMatch) return [];

  return detectDestructiveOperations(code);
}

/**
 * Whether `after` protects something `before` did not: protection turned
 * on; widened to everything (both lists empty) from a narrower setting; or a database or a
 * collection added to its list. Turning it off, narrowing it and an identical save are false.
 * The profile edit stops the connection's running queries when this holds.
 */
export function protectsMore(
  before: WriteProtectionInput | undefined,
  after: WriteProtectionInput | undefined
): boolean {
  if (!after?.enabled) return false;
  if (!before?.enabled) return true;
  const beforeDbs = before.protectedDatabases ?? [];
  const beforeColls = before.protectedCollections ?? [];
  const afterDbs = after.protectedDatabases ?? [];
  const afterColls = after.protectedCollections ?? [];
  const everything = (dbs: string[], colls: string[]) => dbs.length === 0 && colls.length === 0;
  if (everything(beforeDbs, beforeColls)) return false;
  if (everything(afterDbs, afterColls)) return true;
  return (
    afterDbs.some((name) => !beforeDbs.includes(name)) ||
    afterColls.some((name) => !beforeColls.includes(name))
  );
}

/**
 * Is this database or collection inside the connection's protected scope? For operations with no
 * query text to scan (a sidebar drop, a rename, an index change), with the same OR logic and
 * empty-means-everything rule as `checkWriteProtection`, so one setting means one thing everywhere.
 * With `collectionName` omitted (a database-wide action) it fails safe: any configured collection
 * filter protects it, because `protectedCollections` are bare names and the sidecar cannot prove a
 * database holds none without listing it. The broad answer costs one warning; the narrow one could
 * drop a protected collection silently.
 */
export function isProtectedTarget(
  writeProtection: WriteProtectionInput | undefined,
  dbName: string,
  collectionName?: string
): boolean {
  if (!writeProtection?.enabled) return false;

  const dbs = writeProtection.protectedDatabases ?? [];
  const colls = writeProtection.protectedCollections ?? [];

  // No specific items: protect everything.
  if (dbs.length === 0 && colls.length === 0) return true;

  if (dbs.includes(dbName)) return true;

  // A whole-database action: any collection filter counts, as the header explains.
  if (collectionName === undefined) return colls.length > 0;

  return colls.includes(collectionName);
}

/**
 * The database and the collection of a namespace, as `isProtectedTarget` takes them:
 * `shop.orders` gives both, and `shop` or an empty namespace gives no collection. A command
 * namespace (`shop.$cmd`, `admin.$cmd.aggregate`) names no collection either, because the command
 * can act on any collection of the database.
 */
export function splitNamespace(namespace: string): { dbName: string; collectionName?: string } {
  const dot = namespace.indexOf('.');
  if (dot === -1) return { dbName: namespace };
  const dbName = namespace.slice(0, dot);
  const collectionName = namespace.slice(dot + 1);
  return collectionName === '' || collectionName === '$cmd' || collectionName.startsWith('$cmd.')
    ? { dbName }
    : { dbName, collectionName };
}
