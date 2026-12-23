/**
 * The one way the query proxy issues a driver call. The run's signal goes into the method's
 * options, so Stop and the deadline end the call on the client and on the server. A promise joins
 * the run's pending set, so the run is not done while a call the script did not await still runs.
 * A call that is not a known read is reported before it is sent, because it may write.
 */

/** Where each `Collection` method takes its options. */
export const COLLECTION_OPTIONS_INDEX: Readonly<Record<string, number>> = {
  find: 1,
  findOne: 1,
  aggregate: 1,
  countDocuments: 1,
  estimatedDocumentCount: 0,
  distinct: 2,
  insertOne: 1,
  insertMany: 1,
  updateOne: 2,
  updateMany: 2,
  deleteOne: 1,
  deleteMany: 1,
  replaceOne: 2,
  findOneAndUpdate: 2,
  findOneAndDelete: 1,
  findOneAndReplace: 2,
  bulkWrite: 1,
  createIndex: 1,
  createIndexes: 1,
  dropIndex: 1,
  drop: 0,
  rename: 1,
  dropIndexes: 0,
  indexes: 0,
  indexExists: 1,
  indexInformation: 0,
  isCapped: 0,
  options: 0,
  listIndexes: 0,
  watch: 1
};

/**
 * The `Collection` methods that only read. `find` and `aggregate` send nothing until the cursor
 * is read, and a `$out` or `$merge` stage is reported as a write stage.
 */
export const COLLECTION_READ_METHODS = new Set([
  'find',
  'findOne',
  'aggregate',
  'countDocuments',
  'estimatedDocumentCount',
  'distinct',
  'count',
  'indexes',
  'indexExists',
  'indexInformation',
  'isCapped',
  'options',
  'listIndexes',
  'listSearchIndexes',
  'watch'
]);

/** The `Db` methods that only read. */
export const DB_READ_METHODS = new Set([
  'aggregate',
  'listCollections',
  'collections',
  'indexInformation',
  'stats',
  'profilingLevel',
  'watch'
]);

/** The `Admin` methods other than `command` that only read. */
export const ADMIN_READ_METHODS = new Set([
  'buildInfo',
  'serverInfo',
  'serverStatus',
  'ping',
  'validateCollection',
  'listDatabases',
  'replSetGetStatus'
]);

/**
 * The `Admin` helpers that only wrap `Admin.command`, which takes no signal (driver 7.9), and the
 * command each sends. The proxy sends that command through `Db.command` on the admin database.
 */
export const ADMIN_COMMAND_HELPERS: Readonly<Record<string, Readonly<Record<string, 1>>>> = {
  buildInfo: { buildinfo: 1 },
  serverInfo: { buildinfo: 1 },
  serverStatus: { serverStatus: 1 },
  ping: { ping: 1 },
  replSetGetStatus: { replSetGetStatus: 1 }
};

/**
 * The command document of an `Admin` helper, for the write guard. `null` is a helper this list does
 * not know, such as one a later driver adds, and the proxy refuses it under write protection.
 */
export function adminHelperCommand(
  name: string,
  args: readonly unknown[]
): Record<string, unknown> | null {
  const command = ADMIN_COMMAND_HELPERS[name];
  if (command) return { ...command };
  if (name === 'listDatabases') return { listDatabases: 1 };
  if (name === 'removeUser') return { dropUser: args[0] };
  // The driver copies every option into the command, so `repair` is judged here too.
  if (name === 'validateCollection') return { validate: args[0], ...(args[1] as object) };
  return null;
}

/**
 * Where the other `Admin` helpers that read a signal take their options. `validateCollection` is
 * not here: it copies every option into its command, so a signal would go to the server.
 */
export const ADMIN_OPTIONS_INDEX: Readonly<Record<string, number>> = {
  listDatabases: 0,
  removeUser: 1
};

/** Where each `Db` method takes its options. */
export const DB_OPTIONS_INDEX: Readonly<Record<string, number>> = {
  command: 1,
  runCursorCommand: 1,
  aggregate: 1,
  listCollections: 1,
  collections: 0,
  createCollection: 1,
  dropCollection: 1,
  dropDatabase: 0,
  renameCollection: 2,
  createIndex: 2,
  indexInformation: 1,
  stats: 0,
  removeUser: 1,
  setProfilingLevel: 1,
  profilingLevel: 0,
  watch: 1
};

export interface CallRun {
  signal?: AbortSignal | undefined;
  pending: Set<Promise<unknown>>;
  /** Told before a call that is not a known read is sent. */
  onWrite: () => void;
}

/** Puts the signal into the options at `at`, copying the caller's bag. */
function withSignal(args: unknown[], at: number | undefined, signal: AbortSignal | undefined) {
  if (!signal || at === undefined) return args;
  const next = [...args];
  const options = next[at];
  if (options && typeof options === 'object' && !Array.isArray(options)) {
    next[at] = { ...(options as object), signal };
  } else {
    while (next.length < at) next.push(undefined);
    next[at] = { signal };
  }
  return next;
}

/**
 * Calls `method` on `target` with the run's signal at `optionsAt`, and holds a returned promise.
 * A method with no `optionsAt` takes no signal: the run holds its promise only until the signal
 * aborts, so a Stop or the deadline settles the run while the call may still run on the server,
 * and its answer goes nowhere. `reads` is true only for a call known to read.
 */
export function issueCall(
  run: CallRun,
  method: (...args: never[]) => unknown,
  target: object,
  args: unknown[],
  optionsAt: number | undefined,
  reads: boolean
): unknown {
  if (!reads) run.onWrite();
  const call = method as (...a: unknown[]) => unknown;
  const result = call.apply(target, withSignal(args, optionsAt, run.signal));
  holdPending(run, optionsAt === undefined ? untilAborted(result, run.signal) : result);
  return result;
}

/** A promise that settles when `result` does or when `signal` aborts, whichever is first. */
function untilAborted(result: unknown, signal: AbortSignal | undefined): unknown {
  if (!signal || !result || typeof (result as { then?: unknown }).then !== 'function') {
    return result;
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      signal.removeEventListener('abort', done);
      resolve();
    };
    if (signal.aborted) return resolve();
    signal.addEventListener('abort', done, { once: true });
    Promise.resolve(result).then(done, done);
  });
}

/** Joins a promise to the run's pending set; the catch stops an unhandled rejection. */
export function holdPending(run: CallRun, result: unknown): void {
  if (result && typeof (result as { then?: unknown }).then === 'function') {
    run.pending.add(Promise.resolve(result).catch(() => {}));
  }
}
