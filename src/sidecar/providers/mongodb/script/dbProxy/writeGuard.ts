import {
  isProtectedTarget,
  splitNamespace,
  type WriteProtectionInput
} from '@shared/writeProtection';

/**
 * Write protection at the driver proxy, which sees every call the text scan cannot (bracket
 * names, aliases, `db.command({ drop })`). `db.command` is an allowlist of reads; methods are a
 * closed blocklist. Scope is judged per call, on the sent form (`sentForm.ts`).
 */

/** Thrown into the user's script. Distinct so a caller can tell it from a driver failure. */
export class WriteProtectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WriteProtectionError';
  }
}

/** The bulk-op initializers are refused here: their builder executes out of the proxy's sight. */
export const DESTRUCTIVE_COLLECTION_METHODS = new Set([
  'insertOne',
  'insertMany',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'bulkWrite',
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
  'drop',
  'rename',
  'createIndex',
  'createIndexes',
  'createSearchIndex',
  'createSearchIndexes',
  'dropIndex',
  'dropIndexes',
  'dropSearchIndex',
  'updateSearchIndex',
  'insert',
  'update',
  'remove',
  'save',
  'findAndModify',
  'mapReduce'
]);

/** `Db` methods that modify the database or its profiler. */
export const DESTRUCTIVE_DB_METHODS = new Set([
  'dropDatabase',
  'dropCollection',
  'createCollection',
  'renameCollection',
  'createIndex',
  'removeUser',
  'setProfilingLevel'
]);

/** Commands `db.command()` may run while protected; everything else is refused. */
const READ_ONLY_COMMANDS = new Set([
  'aggregate', // `$out`/`$merge` in a raw command document is checked separately
  'buildInfo',
  'collStats',
  'connectionStatus',
  'count',
  'currentOp',
  'dbStats',
  'distinct',
  'explain',
  'find',
  'getMore',
  'getParameter',
  'hello',
  'hostInfo',
  'isMaster',
  'listCollections',
  'listCommands',
  'listDatabases',
  'listIndexes',
  'listSearchIndexes',
  'ping',
  'rolesInfo',
  'serverStatus',
  'top',
  'usersInfo',
  'validate',
  'whatsmyuri'
]);

/** Commands judged by namespace; any other non-read command changes the server and is refused. */
const DATA_COMMANDS = new Set([
  'aggregate',
  'applyops',
  'bulkwrite',
  'clonecollectionascapped',
  'collmod',
  'converttocapped',
  'create',
  'createindexes',
  'delete',
  'drop',
  'dropdatabase',
  'dropindexes',
  'explain',
  'findandmodify',
  'insert',
  'mapreduce',
  'renamecollection',
  'update'
]);

/** The `validate` options that make it change the collection it checks. */
const VALIDATE_WRITE_OPTIONS = ['repair', 'fixMultikey'];

/** `validate` reads, unless an option asks it to repair. Any value but `false` counts as asked. */
function validateRepairs(commandDocument: unknown): boolean {
  const body = commandDocument as Record<string, unknown>;
  return VALIDATE_WRITE_OPTIONS.some((option) => (body[option] ?? false) !== false);
}

/** Whether a raw command document only reads: a known read command that asks for no write. */
export function isReadOnlyCommand(commandDocument: unknown): boolean {
  const name = commandNameOf(commandDocument);
  if (name === undefined || !READ_ONLY_COMMANDS.has(name)) return false;
  if (name === 'validate') return !validateRepairs(commandDocument);
  return !(name === 'aggregate' && commandHasWriteStage(commandDocument));
}

export interface WriteGuard {
  /** Without `collectionName` the operation is database-wide, and the check fails safe. */
  assert(operation: string, collectionName?: string): void;
  /** Refuse a raw command document unless its command is a known read. */
  assertCommand(commandDocument: unknown): void;
  /** `$out` and `$merge` are judged by their own target, maybe in another database. */
  assertPipelineWrites(pipeline: unknown, sourceCollection?: string): void;
  /** A guard for `db.getSiblingDB(name)`, which would otherwise bypass every refusal. */
  forDatabase(otherDbName: string): WriteGuard;
}

/** The command name of a raw command document — its first key. */
function commandNameOf(commandDocument: unknown): string | undefined {
  if (!commandDocument || typeof commandDocument !== 'object' || Array.isArray(commandDocument)) {
    return undefined;
  }
  return Object.keys(commandDocument as Record<string, unknown>)[0];
}

/** The two aggregation stages that write. Both may only appear as a pipeline's LAST outer stage. */
export const WRITE_STAGES = new Set(['$out', '$merge']);

/** Where a `$out` / `$merge` stage sends its documents. `db` is absent when it means "this one". */
export interface WriteStageTarget {
  stage: '$out' | '$merge';
  db?: string;
  coll?: string;
}

/** An unrecognised shape yields a target without `coll`, meaning this database, never no write. */
export function writeStageTargets(pipeline: unknown): WriteStageTarget[] {
  if (!Array.isArray(pipeline)) return [];
  const targets: WriteStageTarget[] = [];
  for (const stage of pipeline) {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) continue;
    for (const [key, rawValue] of Object.entries(stage as Record<string, unknown>)) {
      if (!WRITE_STAGES.has(key)) continue;
      const name = key as '$out' | '$merge';
      const spec =
        name === '$merge' && rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)
          ? (rawValue as { into?: unknown }).into
          : rawValue;
      if (typeof spec === 'string') {
        targets.push({ stage: name, coll: spec });
      } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
        const { db, coll } = spec as { db?: unknown; coll?: unknown };
        targets.push({
          stage: name,
          db: typeof db === 'string' ? db : undefined,
          coll: typeof coll === 'string' ? coll : undefined
        });
      } else {
        targets.push({ stage: name });
      }
    }
  }
  return targets;
}

/** Does a raw `aggregate` command document carry a writing stage? */
function commandHasWriteStage(commandDocument: unknown): boolean {
  const pipeline = (commandDocument as { pipeline?: unknown } | undefined)?.pipeline;
  return writeStageTargets(pipeline).length > 0;
}

/** A namespace a command writes to. No `coll` means the whole database. */
interface CommandTarget {
  db: string;
  coll?: string;
}

/**
 * Commands that can write to any database and whose targets are not read here, in lower case. Only
 * an `explain` of one reaches this check: `assertCommand` refuses the command itself earlier.
 */
const UNREAD_CROSS_DATABASE_COMMANDS = new Set(['copydb', 'clone', 'clonecollection']);

/** The `db.coll` strings a command names, or `null` when one of them is not a string. */
function namespaces(values: unknown[]): CommandTarget[] | null {
  const targets: CommandTarget[] = [];
  for (const value of values) {
    if (typeof value !== 'string') return null;
    const { dbName, collectionName } = splitNamespace(value);
    targets.push(
      collectionName === undefined ? { db: dbName } : { db: dbName, coll: collectionName }
    );
  }
  return targets;
}

/** Namespaces a command can write beyond its database; `null` means unknown, which is refused. */
function commandWriteTargets(
  name: string | undefined,
  commandDocument: unknown,
  dbName: string
): CommandTarget[] | null {
  if (name === undefined) return [];
  const body = commandDocument as Record<string, unknown>;
  // The server accepts `mapreduce` too; other case forms fail there.
  const command = name.toLowerCase();
  if (UNREAD_CROSS_DATABASE_COMMANDS.has(command)) return null;
  switch (command) {
    case 'aggregate':
      return writeStageTargets(body['pipeline']).map((target) =>
        target.coll === undefined
          ? { db: target.db ?? dbName }
          : { db: target.db ?? dbName, coll: target.coll }
      );
    case 'explain':
      return commandWriteTargets(commandNameOf(body[name]), body[name], dbName);
    case 'mapreduce': {
      const out = body['out'];
      if (!out || typeof out !== 'object' || Array.isArray(out)) {
        return [typeof out === 'string' ? { db: dbName, coll: out } : { db: dbName }];
      }
      const spec = out as Record<string, unknown>;
      if ('inline' in spec) return [];
      const db = typeof spec['db'] === 'string' ? spec['db'] : dbName;
      const coll = spec['replace'] ?? spec['merge'] ?? spec['reduce'];
      return [typeof coll === 'string' ? { db, coll } : { db }];
    }
    case 'renamecollection':
      return namespaces([body[name], body['to']]);
    case 'applyops': {
      const ops = body[name];
      if (!Array.isArray(ops)) return null;
      return namespaces(ops.map((op) => (op as { ns?: unknown } | null)?.ns));
    }
    case 'bulkwrite': {
      const nsInfo = body['nsInfo'];
      if (!Array.isArray(nsInfo)) return null;
      return namespaces(nsInfo.map((info) => (info as { ns?: unknown } | null)?.ns));
    }
    default:
      return [];
  }
}

/** `undefined` when nothing is protected or the user confirmed, keeping the hot path free. */
export function createWriteGuard(params: {
  connectionName: string;
  writeProtection: WriteProtectionInput | undefined;
  dbName: string;
  bypass?: boolean;
  /** Told of every refusal, since the query may catch the error. */
  onRefuse?: () => void;
}): WriteGuard | undefined {
  const { connectionName, writeProtection, dbName, bypass, onRefuse } = params;
  if (bypass) return undefined;
  if (!writeProtection?.enabled) return undefined;

  const refuse = (operation: string, collectionName?: string, inDb = dbName): never => {
    onRefuse?.();
    const target = collectionName === undefined ? inDb : `${inDb}.${collectionName}`;
    throw new WriteProtectionError(
      `Write protection blocked: ${operation} on "${target}". ` +
        `Connection "${connectionName}" is write-protected.`
    );
  };

  return {
    assert(operation, collectionName) {
      if (!isProtectedTarget(writeProtection, dbName, collectionName)) return;
      refuse(operation, collectionName);
    },
    assertPipelineWrites(pipeline, sourceCollection) {
      for (const target of writeStageTargets(pipeline)) {
        const targetDb = target.db ?? dbName;
        // No `coll` is asked as a database-wide write, which fails safe.
        const scopes: Array<[string, string | undefined]> = [
          [targetDb, target.coll],
          [dbName, sourceCollection]
        ];
        for (const [scopeDb, scopeColl] of scopes) {
          if (!isProtectedTarget(writeProtection, scopeDb, scopeColl)) continue;
          const where = target.coll === undefined ? '' : ` into "${targetDb}.${target.coll}"`;
          refuse(`aggregation with a ${target.stage} stage${where}`, scopeColl, scopeDb);
        }
      }
    },
    forDatabase(otherDbName) {
      if (otherDbName === dbName) return this;
      return createWriteGuard({
        connectionName,
        writeProtection,
        dbName: otherDbName,
        // A sibling database's refusal is the same run's refusal.
        ...(onRefuse ? { onRefuse } : {})
        // `bypass` is false here; forwarding it could license a write on another database.
      })!;
    },
    assertCommand(commandDocument) {
      const name = commandNameOf(commandDocument);
      // A raw command's target is inside its document, so it is judged by database.
      if (isProtectedTarget(writeProtection, dbName)) {
        if (name === undefined) refuse('db.command with no command name');
        if (!READ_ONLY_COMMANDS.has(name!)) refuse(`db.command({ ${name}: … })`);
        if (name === 'aggregate' && commandHasWriteStage(commandDocument)) {
          refuse('db.command aggregate with a $out or $merge stage');
        }
        if (name === 'validate' && validateRepairs(commandDocument)) {
          refuse('db.command validate with a repair option');
        }
      } else if (
        name !== undefined &&
        !READ_ONLY_COMMANDS.has(name) &&
        !DATA_COMMANDS.has(name.toLowerCase())
      ) {
        refuse(`db.command({ ${name}: … }), which changes the server`);
      }
      // A command can also name ANOTHER database, which this one's scope cannot answer for.
      const targets = commandWriteTargets(name, commandDocument, dbName);
      if (targets === null) refuse(`db.command({ ${name}: … }), which can write to any database`);
      for (const target of targets!) {
        if (!isProtectedTarget(writeProtection, target.db, target.coll)) continue;
        refuse(`db.command({ ${name}: … })`, target.coll, target.db);
      }
    }
  };
}
