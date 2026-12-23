/**
 * The SQL result contract on the server, for every engine. A value is the server's exact text,
 * never parsed; long values keep a UTF-8 prefix in a marker, and large results keep their first
 * rows and say why.
 */

import { RESULT_METADATA_LIMIT, WRITE_OUTCOME_UNKNOWN } from '@shared/providers/providerErrors';
import {
  SQL_EXPLAIN_OPTION_LENGTH_MAX,
  SQL_EXPLAIN_OPTIONS_MAX
} from '@shared/providers/sql/sqlExplain';
import {
  SQL_MAX_COLUMNS,
  SQL_PAGE_OFFSET_MAX,
  SQL_RESULT_CAP,
  SQL_RESULT_PAYLOAD_BYTES,
  SQL_VALUE_BYTES
} from '@shared/providers/sql/sqlLimits';
import type { SqlProviderId } from '@shared/providers/sql/sqlRequest';
import {
  isBytesCell,
  isCutCell,
  SQL_RESULT_VERSION,
  SQLITE_TABLE_STATS_ROWS_MAX,
  SQLITE_TABLE_STATS_TABLES_MAX,
  SQLITE_TABLE_STATS_TEXT_MAX,
  type SqlCategory,
  type SqlCell,
  type SqlColumn,
  type SqlCompletenessReason,
  type SqlNotice,
  type SqlResult,
  type TabularPayload,
  tabularOf,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import { SQL_SCRIPT_MAX_GRIDS, SQL_SCRIPT_MAX_STATEMENTS } from '@shared/providers/sql/sqlScript';
import z from 'zod';

/** The UTF-8 bytes of one notice or error message, and the notices one result keeps. */
export const SQL_MESSAGE_BYTES = 4096;
export const SQL_MAX_NOTICES = 100;

/** More columns than a result holds, or metadata alone over the payload budget. */
export class ResultMetadataLimitError extends Error {
  readonly code = RESULT_METADATA_LIMIT;

  constructor(reason: 'columns' | 'bytes') {
    super(
      reason === 'columns'
        ? `The result has more than ${SQL_MAX_COLUMNS} columns (${RESULT_METADATA_LIMIT}). Select fewer columns.`
        : `The result's column metadata passes the result size limit (${RESULT_METADATA_LIMIT}). Select fewer columns.`
    );
    this.name = 'ResultMetadataLimitError';
  }
}

export const CATEGORIES = [
  'boolean',
  'integer',
  'decimal',
  'float',
  'date',
  'time',
  'timestamp',
  'interval',
  'json',
  'array',
  'binary',
  'text',
  'other'
] as const satisfies readonly SqlCategory[];

const utf8Bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** A cut value: its prefix within the value bound and shorter than the value it came from. */
const truncatedSchema = z
  .strictObject({
    kind: z.literal('truncated'),
    prefix: z.string(),
    originalBytes: z.number().int().positive()
  })
  .refine(
    (cell) =>
      utf8Bytes(cell.prefix) <= SQL_VALUE_BYTES && utf8Bytes(cell.prefix) < cell.originalBytes,
    'a cut prefix is within the value bound and shorter than its value'
  );
/** Lowercase hex within the value bound; only engines with `allowBytes`. */
const bytesSchema = z
  .strictObject({
    kind: z.literal('bytes'),
    hex: z.string().regex(/^(?:[0-9a-f]{2})*$/),
    originalBytes: z.number().int().positive()
  })
  .refine(
    (cell) => cell.hex.length <= SQL_VALUE_BYTES && cell.hex.length / 2 <= cell.originalBytes,
    'a bytes value is within the value bound and no longer than its value'
  );
const cellSchemaOf = (allowBytes: boolean) =>
  allowBytes
    ? z.union([z.string(), z.null(), truncatedSchema, bytesSchema])
    : z.union([z.string(), z.null(), truncatedSchema]);

/** A column with no type OID; each engine names its one value format. */
export function neutralColumnSchemaOf(format: string): z.ZodType<SqlColumn> {
  return z.strictObject({
    id: z.string(),
    ordinal: z.number().int().nonnegative(),
    name: z.string(),
    typeName: z.string(),
    format: z.literal(format),
    category: z.enum(CATEGORIES),
    timeZone: z.string().min(1).max(128).optional()
  }) as z.ZodType<SqlColumn>;
}

/** Rows for SQL's payload and a Redis result's `table`. */
export const tabularSchemaOf = (columnSchema: z.ZodType<SqlColumn>, allowBytes: boolean) =>
  z
    .strictObject({
      kind: z.literal('tabular'),
      columns: z.array(columnSchema).max(SQL_MAX_COLUMNS),
      rows: z.array(z.array(cellSchemaOf(allowBytes))),
      completeness: z.strictObject({
        rowsComplete: z.boolean(),
        valuesComplete: z.boolean(),
        reason: z.enum(['complete', 'row-limit', 'byte-limit', 'value-limit']),
        continuation: z.null(),
        rerunRequired: z.boolean()
      })
    })
    .superRefine((payload, ctx) => {
      payload.columns.forEach((column, index) => {
        if (column.ordinal !== index || column.id !== `c${index}`) {
          ctx.addIssue({ code: 'custom', message: `column ${index} must be c${index}` });
        }
      });
      if (payload.rows.some((row) => row.length !== payload.columns.length)) {
        ctx.addIssue({ code: 'custom', message: 'every row has one cell per column' });
      }
      // A json column holds JSON text: its bytes stay text with a notice.
      const jsonColumns = payload.columns.filter((column) => column.category === 'json');
      if (
        jsonColumns.length > 0 &&
        payload.rows.some((row) => jsonColumns.some((column) => isBytesCell(row[column.ordinal])))
      ) {
        ctx.addIssue({ code: 'custom', message: 'a json column holds no bytes cell' });
      }
      const { rowsComplete, valuesComplete, reason, rerunRequired } = payload.completeness;
      const cut = payload.rows.some((row) => row.some((cell) => isCutCell(cell)));
      const expected = rowsComplete
        ? valuesComplete
          ? ['complete']
          : ['value-limit']
        : ['row-limit', 'byte-limit'];
      if (!expected.includes(reason)) {
        ctx.addIssue({ code: 'custom', message: `the reason ${reason} does not match the flags` });
      }
      // A cut value needs `valuesComplete` false.
      if (cut && valuesComplete) {
        ctx.addIssue({ code: 'custom', message: 'a cut value makes the values incomplete' });
      }
      // Only an incomplete read asks for a rerun; a write's rows never do.
      if (rerunRequired && rowsComplete && valuesComplete) {
        ctx.addIssue({ code: 'custom', message: 'a complete payload needs no rerun' });
      }
    });

/** An Explain mode and option words; the run checks the words, this only their shape. */
export const sqlExplainRequestSchema = z.strictObject({
  mode: z.enum(['estimate', 'analyze']),
  options: z
    .array(
      z
        .string()
        .regex(/^[A-Z_]+( [A-Z_]+)?$/)
        .max(SQL_EXPLAIN_OPTION_LENGTH_MAX)
    )
    .max(SQL_EXPLAIN_OPTIONS_MAX)
});

const commandSchema = z.strictObject({
  kind: z.literal('command'),
  command: z.string().min(1),
  affectedRows: z
    .string()
    .regex(/^\d{1,30}$/)
    .nullable()
});

const errorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  sqlState: z
    .string()
    .regex(/^[0-9A-Z]{5}$/)
    .optional(),
  serverCode: z.number().int().nonnegative().optional(),
  serverCodeName: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,63}$/)
    .optional(),
  position: z.number().int().nonnegative().optional(),
  detail: z.string().optional(),
  hint: z.string().optional(),
  constraint: z.string().optional(),
  changeIndex: z.number().int().nonnegative().optional()
});

const noticeSchema = z.strictObject({
  severity: z.string(),
  code: z.string().optional(),
  message: z.string().refine((text) => utf8Bytes(text) <= SQL_MESSAGE_BYTES, 'at most 4 KiB')
});

/** An engine's result schema, read or write, for its provider id and column schema. */
export function sqlResultSchemaOf(
  providerId: z.ZodType<SqlProviderId>,
  columnSchema: z.ZodType<SqlColumn>,
  /** `allowBytes`: the engine gives bytes that are not UTF-8 as a typed cell. */
  options: { allowBytes?: boolean } = {}
): z.ZodType<SqlResult> {
  // A script's kept results are results of the same engine, with no script of their own.
  const kept = resultSchemaOf(providerId, columnSchema, options, undefined);
  return resultSchemaOf(providerId, columnSchema, options, kept);
}

/** A script's statements and its kept results. */
function scriptSchemaOf(kept: z.ZodType<SqlResult>) {
  const step = z.strictObject({
    index: z.number().int().nonnegative(),
    sourceStartUtf16: z.number().int().nonnegative(),
    sourceEndUtf16: z.number().int().nonnegative(),
    command: z.string().min(1),
    status: z.enum(['success', 'error', 'cancelled', 'unknown', 'skipped', 'rolled-back']),
    executionTimeMs: z.number().nonnegative(),
    affectedRows: z
      .string()
      .regex(/^\d{1,30}$/)
      .nullable()
      .optional(),
    writeOutcome: z
      .enum(['not-dispatched', 'rolled-back', 'committed', 'unknown', 'pending'])
      .optional(),
    rowCount: z.number().int().nonnegative().optional(),
    error: z
      .strictObject({
        code: z.string().min(1),
        message: z.string().refine((text) => utf8Bytes(text) <= SQL_MESSAGE_BYTES, 'at most 4 KiB')
      })
      .optional(),
    result: z.number().int().nonnegative().optional()
  });
  return z
    .strictObject({
      steps: z.array(step).min(1).max(SQL_SCRIPT_MAX_STATEMENTS),
      results: z.array(kept).max(SQL_SCRIPT_MAX_GRIDS)
    })
    .superRefine((script, ctx) => {
      const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
      if (script.steps.some((one, at) => one.index !== at)) issue('the steps are in order');
      const named = script.steps.flatMap((one) => (one.result === undefined ? [] : [one.result]));
      if (named.some((at) => at >= script.results.length)) issue('a step names a kept result');
      if (new Set(named).size !== named.length) issue('each kept result is one step');
    });
}

function resultSchemaOf(
  providerId: z.ZodType<SqlProviderId>,
  columnSchema: z.ZodType<SqlColumn>,
  options: { allowBytes?: boolean },
  kept: z.ZodType<SqlResult> | undefined
): z.ZodType<SqlResult> {
  const schema = z
    .strictObject({
      ...(kept ? { script: scriptSchemaOf(kept).optional() } : {}),
      version: z.literal(SQL_RESULT_VERSION),
      providerId,
      operationId: z.string().min(1),
      requestDigest: z.string().min(1),
      status: z.enum(['success', 'error', 'cancelled', 'unknown']),
      executedAt: z.string().datetime(),
      executionTimeMs: z.number().nonnegative(),
      connectionTimeMs: z.number().nonnegative(),
      resultLimit: z.number().int().min(SQL_RESULT_CAP.min).max(SQL_RESULT_CAP.max),
      rowOffset: z.number().int().min(0).max(SQL_PAGE_OFFSET_MAX).optional(),
      statementClass: z.enum(['read', 'dml', 'ddl']),
      requestRevision: z.number().int().positive().optional(),
      statement: z
        .strictObject({
          sourceStartUtf16: z.number().int().nonnegative(),
          sourceEndUtf16: z.number().int().nonnegative()
        })
        .optional(),
      command: z.string().min(1).optional(),
      payload: z
        .discriminatedUnion('kind', [
          tabularSchemaOf(columnSchema, options.allowBytes === true),
          commandSchema
        ])
        .optional(),
      affectedRows: z
        .string()
        .regex(/^\d{1,30}$/)
        .nullable()
        .optional(),
      countUnavailable: z.literal(true).optional(),
      writeOutcome: z
        .enum(['not-dispatched', 'rolled-back', 'committed', 'unknown', 'pending'])
        .optional(),
      commitAcknowledgedAt: z.string().datetime().optional(),
      error: errorSchema.optional(),
      notices: z.array(noticeSchema).max(SQL_MAX_NOTICES).optional(),
      noticesTruncated: z.boolean().optional(),
      cancellation: z.strictObject({ reason: z.string(), confirmation: z.string() }).optional(),
      rowsWithheld: z.literal(true).optional(),
      boundValues: z.literal(true).optional(),
      inTransaction: z.literal(true).optional(),
      noTransaction: z.literal(true).optional(),
      // A ClickHouse grid batch's changes: at most the 50 of its limit, with room.
      changes: z
        .array(
          z.strictObject({
            changeIndex: z.number().int().nonnegative(),
            kind: z.enum(['update', 'delete', 'insert']),
            status: z.enum(['applied', 'not-applied', 'unknown']),
            detail: z.string().max(1000).nullable()
          })
        )
        .max(100)
        .optional(),
      serverStats: z
        .strictObject({
          readRows: z.string().regex(/^\d{1,20}$/),
          readBytes: z.string().regex(/^\d{1,20}$/)
        })
        .optional(),
      // A sum over the tables a statement reads, so it can be above UInt64.
      estimate: z
        .strictObject({
          parts: z.string().regex(/^\d{1,40}$/),
          rows: z.string().regex(/^\d{1,40}$/),
          marks: z.string().regex(/^\d{1,40}$/)
        })
        .optional(),
      // A SQLite Explain's tables and their sqlite_stat1 rows.
      tableStats: z
        .strictObject({
          stat1: z.boolean(),
          tables: z
            .array(
              z.strictObject({
                name: z.string().max(SQLITE_TABLE_STATS_TEXT_MAX),
                stats: z
                  .array(
                    z.strictObject({
                      index: z.string().max(SQLITE_TABLE_STATS_TEXT_MAX).nullable(),
                      stat: z.string().max(SQLITE_TABLE_STATS_TEXT_MAX)
                    })
                  )
                  .max(SQLITE_TABLE_STATS_ROWS_MAX)
              })
            )
            .max(SQLITE_TABLE_STATS_TABLES_MAX)
        })
        .optional(),
      // The Explain request the sidecar sent: the option words are the engine's own.
      explain: sqlExplainRequestSchema.optional()
    })
    .superRefine((result, ctx) => {
      const rule = (ok: boolean, message: string) => {
        if (!ok) ctx.addIssue({ code: 'custom', message });
      };
      const table = result.payload?.kind === 'tabular' ? result.payload : undefined;
      if (result.rowsWithheld) {
        rule(
          (table?.rows.length ?? 0) === 0 && result.notices === undefined,
          'a withheld result has no rows and no notices'
        );
      } else if (table && !table.completeness.valuesComplete) {
        rule(
          table.rows.some((row) => row.some((cell) => isCutCell(cell))),
          'the values are incomplete only when a value is cut'
        );
      }
      rule(
        result.error?.code !== WRITE_OUTCOME_UNKNOWN || result.status === 'unknown',
        'only an unknown outcome has WRITE_OUTCOME_UNKNOWN'
      );
      const write = result.statementClass !== 'read';
      if (write) {
        // A write names how it ended, in the words of its status.
        const allowed = {
          // `pending`: the write ran in a tab's open transaction.
          success: ['committed', 'pending'],
          error: ['not-dispatched', 'rolled-back'],
          cancelled: ['not-dispatched', 'rolled-back'],
          unknown: ['unknown']
        }[result.status];
        rule(
          result.writeOutcome !== undefined && allowed.includes(result.writeOutcome),
          `a ${result.status} write has the outcome ${allowed.join(' or ')}`
        );
        rule(
          result.commitAcknowledgedAt === undefined || result.writeOutcome === 'committed',
          'only a committed write has a commit time'
        );
        if (table) {
          rule(!table.completeness.rerunRequired, "a write's returned rows never ask for a rerun");
        }
        // Only a committed or pending write has a count to trust.
        if (result.writeOutcome === 'committed' || result.writeOutcome === 'pending') {
          rule(
            result.command !== undefined && result.affectedRows !== undefined,
            'a committed or pending write has its command and its count'
          );
        } else {
          rule(
            result.affectedRows === undefined && result.countUnavailable === undefined,
            'a write that did not commit has no count'
          );
        }
        rule(
          result.countUnavailable === undefined || result.affectedRows === null,
          'a count that is unavailable is null'
        );
        if (result.payload?.kind === 'command') {
          rule(
            result.payload.command === result.command &&
              result.payload.affectedRows === result.affectedRows,
            'the command payload repeats the command and the count'
          );
        }
      } else {
        rule(
          result.writeOutcome === undefined &&
            result.affectedRows === undefined &&
            result.countUnavailable === undefined &&
            result.commitAcknowledgedAt === undefined,
          'a read has no write fields'
        );
        rule(result.payload === undefined || table !== undefined, 'a read has rows, not a command');
        rule(result.status !== 'unknown', 'only a write has an unknown outcome');
        if (table) {
          const { rowsComplete, valuesComplete, rerunRequired } = table.completeness;
          rule(
            rerunRequired === !(rowsComplete && valuesComplete),
            'rerunRequired must say whether the read is complete'
          );
        }
      }
      if (result.status === 'success') {
        rule(result.payload !== undefined, 'a success has a payload');
        rule(
          result.error === undefined && result.cancellation === undefined,
          'a success has no error'
        );
        rule((table?.rows.length ?? 0) <= result.resultLimit, 'at most the row cap');
      } else if (result.status === 'unknown') {
        rule(
          result.error?.code === WRITE_OUTCOME_UNKNOWN && result.error.retryable === false,
          'an unknown outcome has WRITE_OUTCOME_UNKNOWN, not retryable'
        );
        rule(result.payload === undefined, 'an unknown outcome has no payload');
        rule(result.cancellation === undefined, 'an unknown outcome has no cancellation');
      } else if (result.status === 'error') {
        rule(result.error !== undefined, 'an error has an error');
        rule(result.payload === undefined, 'an error has no payload');
        rule(result.cancellation === undefined, 'an error has no cancellation');
      } else {
        rule(result.cancellation !== undefined, 'a cancelled result has its cancellation');
        rule(result.payload === undefined, 'a cancelled result has no payload');
        rule(result.error === undefined, 'a cancelled result has no error');
      }
    });
  // The optional `script` is in the shape only with `kept`, so its type is SqlResult's by hand.
  return schema as unknown as z.ZodType<SqlResult>;
}

/** The code only; an unknown outcome keeps its text, since "failed" would be false. */
export function withheldErrorMessage(code: string): string {
  if (code === WRITE_OUTCOME_UNKNOWN) return WRITE_OUTCOME_UNKNOWN_TEXT;
  return `The query failed (${code}).`;
}

/**
 * The disk copy: no error `detail`, `hint` or `constraint`. With `storeRows` false, no rows or
 * notices, and a generic error message, since database messages can quote values.
 */
export function storedSqlResult(result: SqlResult, storeRows: boolean): SqlResult {
  const { notices, noticesTruncated, script: ran, ...plain } = result;
  // A script's kept results go to disk by the same rule, and so do its steps' messages.
  const rest = ran
    ? {
        ...plain,
        script: {
          steps: ran.steps.map((step) =>
            storeRows || !step.error
              ? step
              : {
                  ...step,
                  error: { code: step.error.code, message: withheldErrorMessage(step.error.code) }
                }
          ),
          results: ran.results.map((one) => storedSqlResult(one, storeRows))
        }
      }
    : plain;
  const error = result.error
    ? {
        code: result.error.code,
        message: storeRows ? result.error.message : withheldErrorMessage(result.error.code),
        retryable: result.error.retryable,
        ...(result.error.sqlState ? { sqlState: result.error.sqlState } : {}),
        ...(result.error.serverCode !== undefined ? { serverCode: result.error.serverCode } : {}),
        ...(result.error.serverCodeName ? { serverCodeName: result.error.serverCodeName } : {}),
        ...(result.error.position !== undefined ? { position: result.error.position } : {})
      }
    : undefined;
  if (storeRows) {
    return {
      ...rest,
      ...(notices ? { notices } : {}),
      ...(noticesTruncated ? { noticesTruncated } : {}),
      ...(error ? { error } : {})
    };
  }
  return {
    ...rest,
    // A command summary holds no value; a table keeps its columns and completeness.
    ...(result.payload
      ? {
          payload:
            result.payload.kind === 'tabular' ? { ...result.payload, rows: [] } : result.payload
        }
      : {}),
    ...(error ? { error } : {}),
    rowsWithheld: true
  };
}

/** `text` cut to at most `maxBytes` of UTF-8, at a character boundary; `cut` says it was. */
export function utf8Prefix(text: string, maxBytes: number): { text: string; cut: boolean } {
  // A UTF-16 code unit is at most three UTF-8 bytes, so a short text needs no count.
  if (text.length * 3 <= maxBytes) return { text, cut: false };
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return { text, cut: false };
  let end = maxBytes;
  // Step back over continuation bytes (10xxxxxx) to the start of the character the cut splits.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString('utf8'), cut: true };
}

/** Exact text, NULL, or a marker over `valueBytes`; non-UTF-8 becomes a capped hex cell. */
export function cellOf(value: string | null | Uint8Array, valueBytes = SQL_VALUE_BYTES): SqlCell {
  if (value === null) return null;
  if (value instanceof Uint8Array) {
    const kept = value.subarray(0, Math.floor(valueBytes / 2));
    return { kind: 'bytes', hex: Buffer.from(kept).toString('hex'), originalBytes: value.length };
  }
  const prefix = utf8Prefix(value, valueBytes);
  if (!prefix.cut) return value;
  return {
    kind: 'truncated',
    prefix: prefix.text,
    originalBytes: Buffer.byteLength(value, 'utf8')
  };
}

/** Messages and notices within their bounds: 100 notices, 4 KiB each. */
export function boundedNotices(notices: readonly SqlNotice[]): {
  notices: SqlNotice[];
  truncated: boolean;
} {
  let truncated = notices.length > SQL_MAX_NOTICES;
  const kept = notices.slice(0, SQL_MAX_NOTICES).map((notice) => {
    const message = utf8Prefix(notice.message, SQL_MESSAGE_BYTES);
    truncated ||= message.cut;
    return { ...notice, message: message.text };
  });
  return { notices: kept, truncated };
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

/** The reason of a result that is not complete, by precedence. */
function reasonOf(
  byteLimited: boolean,
  rowLimited: boolean,
  valueCut: boolean
): SqlCompletenessReason {
  if (byteLimited) return 'byte-limit';
  if (rowLimited) return 'row-limit';
  if (valueCut) return 'value-limit';
  return 'complete';
}

/** The bounds of one read's rows. */
export interface CollectorLimits {
  rowLimit: number;
  reservedBytes: number;
  payloadBytes?: number;
  valueBytes?: number;
}

/**
 * Keeps up to `rowLimit` rows; one more proves the cap. A row over the byte budget stops the read;
 * `fitResultBudget` checks the whole envelope at the end.
 */
export class TabularCollector {
  private readonly rows: SqlCell[][] = [];
  private bytes = 0;
  private rowLimited = false;
  private byteLimited = false;
  private valueCut = false;

  private readonly columns: SqlColumn[];
  private readonly limits: CollectorLimits;

  constructor(columns: SqlColumn[], limits: CollectorLimits) {
    this.columns = columns;
    this.limits = limits;
  }

  /** The rows a read may still fetch: the rest of the cap and one look-ahead row. */
  get wanted(): number {
    return this.done ? 0 : this.limits.rowLimit + 1 - this.rows.length;
  }

  get done(): boolean {
    return this.rowLimited || this.byteLimited;
  }

  /** Keeps one row; false means stop reading. Raw bytes are bytes that are not UTF-8. */
  accept(row: readonly (string | null | Uint8Array)[]): boolean {
    if (this.done) return false;
    if (this.rows.length >= this.limits.rowLimit) {
      this.rowLimited = true;
      return false;
    }
    const cells = row.map((value) => cellOf(value, this.limits.valueBytes));
    // The row's JSON and the comma before it.
    const size = jsonBytes(cells) + (this.rows.length > 0 ? 1 : 0);
    const budget =
      (this.limits.payloadBytes ?? SQL_RESULT_PAYLOAD_BYTES) - this.limits.reservedBytes;
    if (this.bytes + size > budget) {
      this.byteLimited = true;
      return false;
    }
    this.bytes += size;
    if (cells.some((cell) => isCutCell(cell))) this.valueCut = true;
    this.rows.push(cells);
    return true;
  }

  /** A row the read could not take whole passes the budget: the read stops there. */
  stopAtBudget(): void {
    this.byteLimited = true;
  }

  payload(): TabularPayload {
    const rowsComplete = !this.rowLimited && !this.byteLimited;
    const valuesComplete = !this.valueCut;
    return {
      kind: 'tabular',
      columns: this.columns,
      rows: this.rows,
      completeness: {
        rowsComplete,
        valuesComplete,
        reason: reasonOf(this.byteLimited, this.rowLimited, this.valueCut),
        continuation: null,
        rerunRequired: !(rowsComplete && valuesComplete)
      }
    };
  }
}

/** Fit the envelope within `budgetBytes`, dropping trailing rows; metadata alone over it fails. */
export function fitResultBudget(
  result: SqlResult,
  budgetBytes = SQL_RESULT_PAYLOAD_BYTES
): SqlResult {
  const payload = tabularOf(result);
  if (!payload) {
    if (jsonBytes(result) > budgetBytes) throw new ResultMetadataLimitError('bytes');
    return result;
  }
  if (jsonBytes(result) <= budgetBytes) return result;
  // Measured with the byte-limit flags, which are longer.
  const fitted = (rows: SqlCell[][]): SqlResult => {
    const valueCut = rows.some((row) => row.some((cell) => isCutCell(cell)));
    return {
      ...result,
      payload: {
        ...payload,
        rows,
        completeness: {
          rowsComplete: false,
          valuesComplete: !valueCut,
          reason: 'byte-limit',
          continuation: null,
          rerunRequired: true
        }
      }
    };
  };
  // `false` is one byte longer than `true`.
  const base = jsonBytes(fitted([])) + 1;
  if (base > budgetBytes) throw new ResultMetadataLimitError('bytes');
  let total = base;
  let kept = 0;
  for (const row of payload.rows) {
    const size = jsonBytes(row) + (kept > 0 ? 1 : 0);
    if (total + size > budgetBytes) break;
    total += size;
    kept++;
  }
  return fitted(payload.rows.slice(0, kept));
}
