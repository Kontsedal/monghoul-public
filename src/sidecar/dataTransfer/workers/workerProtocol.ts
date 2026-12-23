/**
 * The typed worker protocol: the four workers (export, import, generate, copy) take one payload
 * shape, discriminated by `workerType`, and send one message shape. Both are Zod schemas checked on
 * each side, and the services' option types come from them. A refused payload is a programming
 * error; its text names the worker type and field paths, never a value, because the payload carries
 * credentials.
 */
import { z } from 'zod';
import { documentConfigSchema } from '../../schema/schemas';

const name = z.string().min(1);

/** A MONGODB-OIDC access token the sidecar's store issued, with its expiry in ms or null. */
const oidcToken = z.object({ accessToken: z.string().min(1), expiresAt: z.number().nullable() });

const awsCredentials = z.object({
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
  sessionToken: z.string().optional()
});

const exportOptionsSchema = z.object({
  limit: z.number().optional(),
  filter: z.string().optional(),
  projection: z.record(z.string(), z.number()).optional(),
  /** Extended JSON mode. */
  ejsonMode: z.enum(['canonical', 'relaxed']).optional(),
  /** One array, or newline-delimited documents. */
  jsonFormat: z.enum(['array', 'ndjson']).optional(),
  prettyPrint: z.boolean().optional(),
  /** Write the file as `.gz`. */
  compress: z.boolean().optional(),
  csvDelimiter: z.string().optional(),
  /** Stringify arrays, or expand them by index. */
  csvFlattenArrays: z.boolean().optional(),
  /** Lead the file with a UTF-8 BOM: see `exportWriters.ts`'s `CSV_BOM`. */
  csvBom: z.boolean().optional(),
  /** See `escapeFormula`. */
  csvEscapeFormulas: z.boolean().optional()
});
export type ExportOptions = z.infer<typeof exportOptionsSchema>;

export const importOptionsSchema = z.object({
  writeStrategy: z.enum(['insert', 'upsert', 'drop-insert']).optional(),
  /** `true` stops at the first failed document; `false` skips it and goes on. */
  stopOnError: z.boolean().optional(),
  /** Turn strings into numbers, booleans and nulls. */
  typeInference: z.boolean().optional(),
  csvDelimiter: z.string().optional(),
  csvHasHeader: z.boolean().optional(),
  /** CSV column name to document field. */
  columnMapping: z.record(z.string(), z.string()).optional(),
  /** A field's forced type. */
  typeMapping: z
    .record(z.string(), z.enum(['string', 'number', 'boolean', 'date', 'objectid']))
    .optional()
});
export type ImportOptions = z.infer<typeof importOptionsSchema>;

const copyOptionsSchema = z.object({
  limit: z.number().optional(),
  filter: z.string().optional(),
  writeMode: z.enum(['insert', 'upsert', 'insertOnly']).optional(),
  copyIndexes: z.boolean().optional()
});
export type CopyOptions = z.infer<typeof copyOptionsSchema>;

/**
 * A connection as a worker gets it: built in the sidecar for the
 * configuration the job read. `options` is the cloneable result of `buildMongoClientOptions`,
 * with the credentials in it; the URI holds no secret; `aws` is rebuilt into a credential
 * provider and `oidc` into a token callback by `openWorkerClient`.
 */
const workerTarget = z.object({
  providerId: z.literal('mongodb'),
  connectionId: name,
  configRevision: z.number().int().min(0),
  nativeConfig: z.object({
    uri: name,
    options: z.record(z.string(), z.unknown()),
    aws: awsCredentials.optional(),
    oidc: oidcToken.optional()
  })
});
export type WorkerTarget = z.infer<typeof workerTarget>;

/** What every payload but copy's carries: the task and the connection it works on. */
const target = {
  taskId: name,
  connection: workerTarget
};

const exportData = z.object({
  workerType: z.literal('exportCollection'),
  ...target,
  dbName: name,
  collectionName: name,
  filePath: name,
  format: z.enum(['csv', 'json', 'xlsx']),
  options: exportOptionsSchema.optional()
});

const importData = z.object({
  workerType: z.literal('importCollection'),
  ...target,
  dbName: name,
  collectionName: name,
  filePath: name,
  format: z.enum(['json', 'csv', 'xlsx']),
  options: importOptionsSchema.optional()
});

const generateData = z.object({
  workerType: z.literal('generateData'),
  ...target,
  dbName: name,
  collectionName: name,
  count: z.number().int().min(1),
  documentConfig: documentConfigSchema.optional()
});

const copyData = z.object({
  workerType: z.literal('copyCollection'),
  taskId: name,
  sourceConnection: workerTarget,
  targetConnection: workerTarget,
  sourceDbName: name,
  sourceCollectionName: name,
  targetDbName: name,
  targetCollectionName: name,
  options: copyOptionsSchema.optional()
});

const WORKER_DATA = {
  exportCollection: exportData,
  importCollection: importData,
  generateData,
  copyCollection: copyData
} as const;

type WorkerType = keyof typeof WORKER_DATA;
export type ExportWorkerData = z.infer<typeof exportData>;
export type ImportWorkerData = z.infer<typeof importData>;
export type GenerateWorkerData = z.infer<typeof generateData>;
export type CopyWorkerData = z.infer<typeof copyData>;
/** What `createWorker` sends a worker. */
export type WorkerData = ExportWorkerData | ImportWorkerData | GenerateWorkerData | CopyWorkerData;

const workerMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('progress'), progress: z.number(), description: z.string() }),
  /**
   * The documents the server acknowledged so far, and whether a batch is sent with no answer yet.
   * A stopped run keeps what it wrote, and the log row names it.
   */
  z.object({
    type: z.literal('written'),
    count: z.number().int().min(0),
    inFlight: z.boolean()
  }),
  z.object({ type: z.literal('success'), result: z.unknown() }),
  z.object({ type: z.literal('error'), error: z.string(), details: z.string().optional() }),
  /** The worker ended at a stop the parent asked for, after its last `written`. */
  z.object({ type: z.literal('stopped') })
]);
/** What a worker sends back. */
export type WorkerMessage = z.infer<typeof workerMessage>;

/** What the parent sends a worker that stops cooperatively. */
export const WORKER_STOP_MESSAGE = { type: 'stop' } as const;

/** Whether a message the worker got from its parent is the stop. */
export function isWorkerStopMessage(input: unknown): boolean {
  return (input as { type?: unknown } | null)?.type === WORKER_STOP_MESSAGE.type;
}

/** The text a job fails with when its worker sent a message of no known shape. */
export const INVALID_WORKER_MESSAGE_TEXT = 'The background task sent an invalid message';

/** The option records whose keys are the user's text: a column, a field, a projection path. */
const RECORDS = new Set(['projection', 'columnMapping', 'typeMapping']);

/**
 * The field paths of a refused value, never the value. A key of one of the RECORDS is shown as
 * `<key>`, because a user can type anything there, a URI with a password included.
 */
function paths(error: z.ZodError): string {
  const each = error.issues.map((issue) => {
    const parts = issue.path.map((part, at) =>
      at > 0 && RECORDS.has(String(issue.path[at - 1])) ? '<key>' : String(part)
    );
    return parts.join('.') || '(root)';
  });
  return [...new Set(each)].join(', ');
}

/** The typed payload, or an error that names the worker type and the invalid fields. */
export function parseWorkerData(input: unknown): WorkerData {
  const workerType = (input as { workerType?: unknown } | null | undefined)?.workerType;
  if (typeof workerType !== 'string' || !Object.hasOwn(WORKER_DATA, workerType)) {
    throw new Error('Unknown worker type');
  }
  const parsed = WORKER_DATA[workerType as WorkerType].safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid ${workerType} worker data: ${paths(parsed.error)}`);
  }
  return parsed.data;
}

/** The typed message, or `null` for a message of no known shape. */
export function parseWorkerMessage(input: unknown): WorkerMessage | null {
  const parsed = workerMessage.safeParse(input);
  return parsed.success ? parsed.data : null;
}
