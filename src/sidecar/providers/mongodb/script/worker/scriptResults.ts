/**
 * The driver's result classes, rebuilt in a script's worker, where the driver is not loaded. A
 * class's methods do not cross a port, so `bulk.execute()` and `bulkWrite()` would answer bare
 * fields. These keep the methods a script calls on them, read from the same fields.
 */

interface RawBulkResult {
  ok?: number;
  writeErrors?: unknown[];
  writeConcernErrors?: unknown[];
  upserted?: Array<{ index: number; _id: unknown }>;
  insertedIds?: unknown[];
}

/** The driver's `WriteError`: one failed write of a bulk, with its code and message. */
class ScriptWriteError {
  readonly err: { index?: number; code?: number; errmsg?: string; errInfo?: unknown; op?: unknown };

  constructor(err: ScriptWriteError['err']) {
    this.err = err;
  }
  get code() {
    return this.err.code;
  }
  get index() {
    return this.err.index;
  }
  get errmsg() {
    return this.err.errmsg;
  }
  get errInfo() {
    return this.err.errInfo;
  }
  getOperation() {
    return this.err.op;
  }
  toJSON() {
    return this.err;
  }
  toString() {
    return `WriteError(${JSON.stringify(this.toJSON())})`;
  }
}

/** The driver's `BulkWriteResult`, with its counts, its id maps and its methods. */
class ScriptBulkWriteResult {
  insertedCount = 0;
  matchedCount = 0;
  modifiedCount = 0;
  deletedCount = 0;
  upsertedCount = 0;
  upsertedIds: Record<number, unknown> = {};
  insertedIds: Record<number, unknown> = {};
  declare readonly result: RawBulkResult;

  constructor(fields: Record<string, unknown>, result: RawBulkResult) {
    Object.assign(this, fields);
    Object.defineProperty(this, 'result', { value: result, enumerable: false });
  }
  get ok() {
    return this.result.ok;
  }
  isOk() {
    return this.result.ok === 1;
  }
  getUpsertedIdAt(index: number) {
    return this.result.upserted?.[index];
  }
  getRawResponse() {
    return this.result;
  }
  hasWriteErrors() {
    return (this.result.writeErrors ?? []).length > 0;
  }
  getWriteErrorCount() {
    return (this.result.writeErrors ?? []).length;
  }
  getWriteErrorAt(index: number) {
    const errors = this.result.writeErrors ?? [];
    return index < errors.length ? errors[index] : undefined;
  }
  getWriteErrors() {
    return this.result.writeErrors ?? [];
  }
  getWriteConcernError() {
    const errors = this.result.writeConcernErrors ?? [];
    return errors.length === 0 ? undefined : errors[errors.length - 1];
  }
  toString() {
    return `BulkWriteResult(${JSON.stringify(this.result)})`;
  }
}

/** The classes that cross by name, and the own fields that hold what their methods read. */
export const CROSSING_CLASSES = new Set(['BulkWriteResult', 'WriteError']);

/** The fields of a driver result to send: its own, and the hidden `result` of a bulk. */
export function classFields(name: string, value: object): Record<string, unknown> {
  const fields: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  if (name === 'BulkWriteResult') fields['result'] = (value as { result?: unknown }).result;
  return fields;
}

/** The worker's class for crossed fields. */
export function rebuildClass(name: string, fields: Record<string, unknown>): object {
  if (name === 'WriteError') return new ScriptWriteError(fields['err'] as ScriptWriteError['err']);
  const { result, ...rest } = fields;
  return new ScriptBulkWriteResult(rest, (result ?? {}) as RawBulkResult);
}
