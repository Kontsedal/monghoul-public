/**
 * The strict schemas of the canonical activity record. A write through the log owner must pass
 * them; a read decodes through them and keeps a record they do
 * not take as an opaque, unavailable one.
 */
import { ACTIVITY_BOUNDS, CONNECTION_STAGES } from '@shared/activity';
import { type CommandRequest, KV_TEST_PROVIDER_ID } from '@shared/providers/command/commandRequest';
import type { MongoRequest } from '@shared/providers/queryRun';
import z from 'zod';
import { clickhouseLocatorSchema } from '../../providers/clickhouse/catalog/clickhouseLocator';
import { postgresqlLocatorSchema } from '../../providers/postgresql/contract/postgresqlLocator';
import { sqlRequestSchema } from '../../providers/sql/run/sqlRequestSchema';

/**
 * The categories and actions this release writes. A provider adds an action here with its
 * schema; a stored record with another one stays readable.
 */
export const ACTIVITY_ACTIONS = {
  connection: ['test', 'open', 'reconnect', 'disconnect'],
  query: ['execute'],
  mutation: ['apply'],
  catalog: ['list', 'describe', 'refresh'],
  // `generate`: Generate Data into a SQL table. MongoDB's writes none.
  transfer: ['export', 'import', 'copy', 'generate'],
  administration: ['create', 'rename', 'drop', 'index', 'users', 'other']
} as const satisfies Record<string, readonly string[]>;

export type ActivityCategory = keyof typeof ACTIVITY_ACTIONS;

/** The surface the work came from. It is not the authorization origin. */
const ACTIVITY_SOURCES = [
  'editor',
  'grid',
  'connection-form',
  'sidebar',
  'tab',
  'mcp',
  'background'
] as const;

export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

const utf8Bytes = (text: string) => Buffer.byteLength(text, 'utf8');
const bounded = (bytes: number) =>
  z.string().refine((value) => utf8Bytes(value) <= bytes, `must be at most ${bytes} bytes`);

/** Cuts `text` to at most `maxBytes` of UTF-8 at a character boundary. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8Bytes(text) <= maxBytes) return { text, truncated: false };
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = utf8Bytes(char);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return { text: text.slice(0, end), truncated: true };
}

const mongoRequestSchema: z.ZodType<MongoRequest> = z.strictObject({
  version: z.literal(1),
  providerId: z.literal('mongodb'),
  kind: z.literal('javascript'),
  database: z.string(),
  text: z.string(),
  readPreference: z.string().optional(),
  // A selection Run's place in the tab's code: offsets, no value.
  selection: z
    .strictObject({ startUtf16: z.number().int().min(0), endUtf16: z.number().int().min(0) })
    .optional()
});

/**
 * A command engine's request: its text as the log keeps it, which is the
 * engine's redaction or the byte count (`redactCommandText`), and its database.
 */
const commandRequestSchema: z.ZodType<CommandRequest> = z.strictObject({
  version: z.literal(1),
  providerId: z.enum(['redis', KV_TEST_PROVIDER_ID]),
  kind: z.literal('command'),
  database: z.string(),
  text: z.string()
});

/**
 * A captured native request (`provider_request`): MongoDB's, a SQL engine's, or a
 * command engine's.
 */
export const nativeRequestSchema = z.union([
  mongoRequestSchema,
  sqlRequestSchema,
  commandRequestSchema
]);

const nativeTargetSchema = z.discriminatedUnion('providerId', [
  z.strictObject({
    providerId: z.literal('mongodb'),
    database: z.string().optional(),
    collection: z.string().optional()
  }),
  z.strictObject({ providerId: z.literal('postgresql'), locator: postgresqlLocatorSchema }),
  z.strictObject({ providerId: z.literal('clickhouse'), locator: clickhouseLocatorSchema })
]);

const label = bounded(ACTIVITY_BOUNDS.labelBytes);

export const safeActivityTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('saved'),
    version: z.literal(1),
    profileId: z.string().min(1).nullable(),
    configRevision: z.number().int().min(1).optional(),
    label,
    native: nativeTargetSchema.optional()
  }),
  z.strictObject({
    kind: z.literal('unsaved-test'),
    version: z.literal(1),
    providerId: z.string().min(1),
    label
  }),
  z.strictObject({ kind: z.literal('app'), version: z.literal(1), label: label.optional() })
]);

const decimal = z.string().regex(/^\d+$/);
const capture = z.enum(['stored', 'suppressed', 'unavailable']);

/** `activity_metadata`: bounded, versioned, with no SQL, value, credential or token in it. */
export const activityMetadataSchema = z
  .strictObject({
    version: z.literal(1),
    capture: z.strictObject({ request: capture, response: capture }),
    counts: z
      .strictObject({
        returned: decimal.optional(),
        affected: decimal.optional(),
        bytes: decimal.optional()
      })
      .optional(),
    error: z
      .strictObject({
        code: z.string().min(1).max(64),
        sqlState: z
          .string()
          .regex(/^[0-9A-Z]{5}$/)
          .optional(),
        // Free text, so an older row still decodes. The owner holds a connection row's to
        // `connectionStageSchema` when it writes it.
        phase: z.string().min(1).max(64).optional()
      })
      .optional(),
    writeOutcome: z
      .enum(['not-dispatched', 'rolled-back', 'committed', 'unknown', 'pending'])
      .optional(),
    /**
     * A run with no write receipt sent a call that may write. The startup sweep ends such a row
     * `unknown`, because the write may be saved.
     */
    writeSent: z.literal(true).optional(),
    /**
     * What an administration write did, as a short description (`dropIndex("a_1")`), never a
     * value or a credential. Not a native request: it opens no draft.
     */
    command: bounded(ACTIVITY_BOUNDS.messageBytes).optional(),
    /**
     * A transfer's facts: the format, the file's base name (never its folder), the
     * collections it moved, and a copy's destination.
     */
    transfer: z
      .strictObject({
        format: z.string().min(1).max(32).optional(),
        fileName: bounded(ACTIVITY_BOUNDS.labelBytes).optional(),
        collections: decimal.optional(),
        /** An import's documents that were not written, and those skipped as duplicates. */
        failed: decimal.optional(),
        duplicates: decimal.optional(),
        /** A Redis import's end in words: its counts and its lines to fix. */
        endText: bounded(ACTIVITY_BOUNDS.messageBytes).optional(),
        destination: z
          .strictObject({
            profileId: z.string().min(1).nullable(),
            label: label.optional(),
            database: z.string().optional(),
            collection: z.string().optional()
          })
          .optional()
      })
      .optional(),
    /** A rename's new name: a database, a collection, or both. */
    renamedTo: z
      .strictObject({ database: label.optional(), collection: label.optional() })
      .optional(),
    /**
     * Why a run ended as it did, or why an attempt started, when the state alone does not say: a
     * newer run, a restart, a lost connection or a retry.
     */
    reason: z.enum(['superseded', 'restart', 'connection-lost', 'retry']).optional(),
    /** A reconnect's number. */
    attempt: z.number().int().min(1).max(1000).optional(),
    stepsTruncated: z.literal(true).optional(),
    /** The display fields the owner cut to their bounds. */
    truncated: z
      .strictObject({ label: z.literal(true).optional(), message: z.literal(true).optional() })
      .optional()
  })
  .refine(
    (value) => utf8Bytes(JSON.stringify(value)) <= ACTIVITY_BOUNDS.metadataBytes,
    `must be at most ${ACTIVITY_BOUNDS.metadataBytes} bytes`
  );

export type ActivityMetadata = z.infer<typeof activityMetadataSchema>;

/** The stage word of a connection row's error. */
export const connectionStageSchema = z.enum(CONNECTION_STAGES);

/**
 * The phases a step can name. `connect` covers a driver's whole handshake, and `identity` a
 * test's identity query.
 */
const ACTIVITY_PHASES = [
  'queued',
  'resolving',
  'tunnel',
  'tcp',
  'tls',
  'auth',
  'select-target',
  'connect',
  'identity',
  'executing',
  'cancelling',
  'committing',
  'cleanup'
] as const;

export type ActivityPhaseName = (typeof ACTIVITY_PHASES)[number];

/**
 * One step as the owner stores it: a phase of `ACTIVITY_PHASES`, an
 * outcome, ms times, and bounded safe metadata. No SQL, value, credential, token, path or preview
 * parameter has a field here.
 */
export const activityStepSchema = z.strictObject({
  phase: z.enum(ACTIVITY_PHASES),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().optional(),
  outcome: z.enum(['success', 'error', 'cancelled', 'skipped']).optional(),
  metadata: z
    .strictObject({
      code: z
        .string()
        .regex(/^[A-Z0-9_]{1,64}$/)
        .optional(),
      attempt: z.number().int().min(1).max(1000).optional(),
      transport: z.enum(['direct', 'ssh', 'socks', 'tls']).optional()
    })
    .optional()
});

/** The identity `begin` records: a registered category, action and source. */
export const activityIdentitySchema = z
  .strictObject({
    operationId: z.string().min(1).max(256),
    parentOperationId: z.string().min(1).max(256).nullable(),
    providerId: z.string().min(1).nullable(),
    category: z.enum(Object.keys(ACTIVITY_ACTIONS) as [ActivityCategory, ...ActivityCategory[]]),
    action: z.string(),
    origin: z.enum(['user', 'mcp', 'system']),
    source: z.enum(ACTIVITY_SOURCES),
    connectionId: z.string().min(1).nullable()
  })
  .refine(
    (value) => (ACTIVITY_ACTIONS[value.category] as readonly string[]).includes(value.action),
    'the action is not registered for the category'
  );
