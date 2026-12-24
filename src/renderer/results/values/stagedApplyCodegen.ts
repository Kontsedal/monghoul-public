/**
 * The apply of a MongoDB edit draft as one script for `tab.executeGenerated`, and the reading of
 * its answer. Pure.
 *
 * Each change is one statement: a `deleteOne` on the `_id`, or one `updateOne` with all its paths,
 * run in `orderedChanges` order (deletes, then updates). The script records each count, stops at
 * the first throw, and answers `{ done, error, name, code }`; it runs in statement mode
 * (`compileUserCode.ts`).
 *
 * An update's filter holds the `_id` and each path's value as read (`oldValueFilter`), so a
 * document another client changed matches nothing and counts 0. Each entry uses `$eq` with the BSON
 * type, so a stored regex is compared, not run, plus `$not: { $type: "array" }`.
 *
 * `parseApplyAnswer` marks each change applied, not applied (with the reason) or unknown. A change
 * whose throw could have reached the server (a network error, a timeout) is unknown: the write may
 * be in the database.
 */

import { collectionCall } from '@shared/codeLiterals';
import type { ExactTypeMark } from '@shared/types';
import { STALE_REVISION } from '@shared/writeConfirmation';
import { serializeTypedValue, serializeValue } from './documentCodegen';
import { markStillHolds } from './exactTypeIndex';
import type { MongoDraftChange, ReadValue } from './mongoEditDraft';

/** A count of 0: the filter matched no document. */
export const CONFLICT_TEXT = 'Another client changed the document, or it is gone.';
/** A change after the one that threw: the script did not send it. */
export const NOT_SENT_TEXT = 'Not sent, because an earlier change failed.';
/** A change the answer does not account for. */
export const NO_ANSWER_TEXT = 'The apply gave no answer for this change. Check the document.';

/** The start of every write-protection refusal of the sidecar. */
const PROTECTION_BLOCKED = 'Write protection blocked';

/** Excludes an array that holds the value: `$eq` and `$type` match one. */
const NOT_ARRAY = '$not: { $type: "array" }';

/** A filter entry of operators, with the array exclusion last. */
const entry = (...operators: string[]): string => `{ ${[...operators, NOT_ARRAY].join(', ')} }`;

/** A JavaScript number as a `Double`, with the sign of -0 kept. */
const doubleCode = (value: number): string =>
  Object.is(value, -0) ? 'Double(-0)' : `Double(${String(value)})`;

/** The widest milliseconds a JavaScript `Date` holds. */
const MAX_DATE_MS = 8.64e15;

/** A plain object whose one key starts with `$`: an Extended JSON wrapper. */
function wrapperKey(value: object): string | undefined {
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0]!.startsWith('$') ? keys[0] : undefined;
}

/**
 * A regex as code the sandbox runs to the same BSON regex, or undefined. bson writes a JavaScript
 * `RegExp` with its `source` and the flags i, m and s, where s comes from the `g` flag. So only a
 * pattern that is its own `source`, with the options i and m, comes back the same. The read is a
 * JavaScript `RegExp` too, which writes a stored `/` as `\/`, so a pattern with `\/` may not be the
 * stored one either.
 */
function regexCode(pattern: string, options: string): string | undefined {
  if (!/^i?m?$/.test(options) || pattern.includes('\\/')) return undefined;
  try {
    if (new RegExp(pattern, options).source !== pattern) return undefined;
  } catch {
    return undefined;
  }
  return `new RegExp(${JSON.stringify(pattern)}, ${JSON.stringify(options)})`;
}

function numberFilter(value: number, mark: ExactTypeMark | undefined): string {
  if (mark && markStillHolds(mark, value)) {
    if (mark.type === 'double') return entry(`$eq: ${doubleCode(value)}`, '$type: "double"');
    if (mark.type === 'negZero') return entry('$eq: Double(-0)', '$type: "double"');
    if (mark.type === 'long') {
      return entry(`$eq: Long(${JSON.stringify(String(mark.value))})`, '$type: "long"');
    }
  }
  // An unmarked whole number is an Int32 in a cursor the kernel read exactly, and may be a Long
  // or a Double in any other result (a `findOne`, a `toArray()`), whose marks the read cannot keep.
  if (Number.isInteger(value)) return entry(`$eq: ${value}`, '$type: ["int", "long", "double"]');
  return entry(`$eq: ${doubleCode(value)}`, '$type: "double"');
}

function wrapperFilter(key: string, value: Record<string, unknown>): string {
  const inner = value[key];
  switch (key) {
    case '$oid':
      return entry(`$eq: ${serializeValue(value)}`);
    case '$date': {
      if (typeof inner === 'string') return entry(`$eq: new Date(${JSON.stringify(inner)})`);
      const millis = Number((inner as { $numberLong?: unknown } | null)?.$numberLong);
      // A date a JavaScript `Date` cannot hold is matched by its type only.
      if (!Number.isSafeInteger(millis) || Math.abs(millis) > MAX_DATE_MS) {
        return entry('$type: "date"');
      }
      return entry(`$eq: new Date(${millis})`);
    }
    case '$numberLong':
      return entry(`$eq: Long(${JSON.stringify(String(inner))})`, '$type: "long"');
    case '$numberDecimal':
      return entry(`$eq: Decimal128(${JSON.stringify(String(inner))})`, '$type: "decimal"');
    case '$numberInt':
      return entry(`$eq: Int32(${Number(inner)})`, '$type: "int"');
    case '$numberDouble':
      return entry(`$eq: ${doubleCode(Number(inner))}`, '$type: "double"');
    case '$binary':
      return entry(`$eq: ${serializeValue(value)}`, '$type: "binData"');
    case '$uuid':
      return entry(`$eq: UUID(${JSON.stringify(String(inner))})`, '$type: "binData"');
    case '$regularExpression': {
      const regex = inner as { pattern?: unknown; options?: unknown };
      const code = regexCode(String(regex.pattern ?? ''), String(regex.options ?? ''));
      return code ? entry(`$eq: ${code}`, '$type: "regex"') : entry('$type: "regex"');
    }
    case '$timestamp': {
      const ts = inner as { t?: unknown; i?: unknown };
      return entry(
        `$eq: Timestamp({ t: ${Number(ts.t)}, i: ${Number(ts.i)} })`,
        '$type: "timestamp"'
      );
    }
    case '$minKey':
      return entry('$type: "minKey"');
    case '$maxKey':
      return entry('$type: "maxKey"');
    case '$code':
      return entry(`$eq: Code(${JSON.stringify(String(inner))})`, '$type: "javascript"');
    case '$symbol':
      return entry(`$eq: ${JSON.stringify(String(inner))}`, '$type: "symbol"');
    case '$undefined':
      return entry('$type: "undefined"');
    case '$dbPointer':
      return entry('$type: "dbPointer"');
    default:
      // A one-key `$` sub-document the marks do not name: it cannot go in `$eq` as it is.
      return entry('$exists: true');
  }
}

/**
 * The filter entry of one path: it matches the value as read and no other. What it cannot match
 * exactly, and why:
 *
 * - negative zero matches 0 too, because MongoDB compares -0 and 0 as equal;
 * - a Decimal128 matches the same number with other trailing zeros (`1.10` and `1.1`);
 * - an unmarked whole number matches an Int32, a Long or a Double of that value (see
 *   `numberFilter`);
 * - a regex with an option other than i and m, or whose pattern JavaScript writes another way,
 *   a date out of a JavaScript `Date`'s range, a DBPointer and a one-key `$` sub-document match by
 *   their type only;
 * - a regex stored with the x, l or u option reads without it, because the read is a JavaScript
 *   `RegExp`, so its filter matches nothing and its change reports a conflict that is not one;
 * - an object or an array matches with `$eq`, which compares numbers across their types, and an
 *   array also matches an array of the same length that holds it as an element.
 */
export function oldValueFilter(read: ReadValue): string {
  if (read.kind === 'absent') return '{ $exists: false }';
  const { value, mark } = read;
  if (value === null || value === undefined) {
    return entry(`$type: ${mark?.type === 'undefined' ? '"undefined"' : '"null"'}`);
  }
  if (typeof value === 'boolean') return entry(`$eq: ${value}`);
  if (typeof value === 'string') return entry(`$eq: ${JSON.stringify(value)}`, '$type: "string"');
  if (typeof value === 'number') return numberFilter(value, mark);
  if (Array.isArray(value)) {
    return `{ $eq: ${serializeValue(value)}, $size: ${value.length} }`;
  }
  if (typeof value === 'object') {
    if (mark?.type === 'literalKey') return entry('$type: "object"');
    const key = wrapperKey(value);
    if (key !== undefined) return wrapperFilter(key, value as Record<string, unknown>);
    return entry(`$eq: ${serializeValue(value)}`);
  }
  return entry('$exists: true');
}

/** The `_id` as code: the filter of every statement holds it. */
function idCode(documentId: unknown): string {
  if (documentId === undefined || documentId === null) {
    throw new Error('A staged change has no _id');
  }
  return serializeValue(documentId);
}

/** One change as one statement: a `deleteOne`, or an `updateOne` with all its paths. */
export function changeStatement(collection: string, change: MongoDraftChange): string {
  const id = idCode(change.documentId);
  if (change.kind === 'delete') {
    return `${collectionCall(collection)}.deleteOne({ _id: ${id} })`;
  }
  const filter = change.fields.map(
    (field) => `${JSON.stringify(field.path)}: ${oldValueFilter(field.before)}`
  );
  const set = change.fields.map(
    (field) =>
      `${JSON.stringify(field.path)}: ${serializeTypedValue(field.after.value, field.after.type)}`
  );
  return `${collectionCall(collection)}.updateOne({ _id: ${id}, ${filter.join(', ')} }, { $set: { ${set.join(', ')} } })`;
}

/**
 * The changes as one script, in the order given. Each statement's count goes into `done`; the
 * first throw ends the script with its message, its class name and its code.
 */
export function stagedApplyScript(
  collection: string,
  changes: readonly MongoDraftChange[]
): string {
  const lines = changes.map((change) => {
    const count = change.kind === 'delete' ? 'deletedCount' : 'matchedCount';
    return `  done.push((await ${changeStatement(collection, change)}).${count});`;
  });
  return [
    'const done = [];',
    'try {',
    ...lines,
    '} catch (error) {',
    '  return { done, error: String(error?.message ?? error), name: String(error?.name ?? ""), code: error?.code ?? null };',
    '}',
    'return { done };'
  ].join('\n');
}

/** What became of one change. */
export type ChangeOutcome =
  | { status: 'applied' }
  | { status: 'notApplied'; reason: string }
  | { status: 'unknown'; reason: string };

/**
 * The error classes of a throw that wrote nothing: the server refused the statement, or the
 * sandbox threw before it went out (a bad value for a constructor).
 */
const NOTHING_WRITTEN = new Set([
  'MongoServerError',
  'MongoInvalidArgumentError',
  'BSONError',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError'
]);

/** The script's answer as `tab.executeGenerated` gives it. */
export interface ApplyAnswer {
  success: boolean;
  error?: string;
  result?: unknown;
}

interface ScriptResult {
  done: number[];
  error?: string;
  name?: string;
}

function scriptResultOf(result: unknown): ScriptResult | undefined {
  if (result === null || typeof result !== 'object') return undefined;
  const { done, error, name } = result as Record<string, unknown>;
  if (!Array.isArray(done) || !done.every((count) => typeof count === 'number')) return undefined;
  return {
    done: done as number[],
    ...(typeof error === 'string' ? { error } : {}),
    ...(typeof name === 'string' ? { name } : {})
  };
}

/** A count as a status: 1 is applied, 0 matched no document. */
function countOutcome(count: number): ChangeOutcome {
  if (count >= 1) return { status: 'applied' };
  if (count === 0) return { status: 'notApplied', reason: CONFLICT_TEXT };
  return { status: 'unknown', reason: NO_ANSWER_TEXT };
}

/** The status of the change that threw. */
function thrownOutcome(error: string, name: string | undefined): ChangeOutcome {
  if (error.startsWith(PROTECTION_BLOCKED) || (name !== undefined && NOTHING_WRITTEN.has(name))) {
    return { status: 'notApplied', reason: error };
  }
  return { status: 'unknown', reason: error };
}

/**
 * The status of each of `count` changes, in the script's order. A run that failed whole refused
 * every change when its error is a stale revision or a write-protection refusal, which the sidecar
 * answers before the script runs; any other failure leaves every change unknown.
 */
export function parseApplyAnswer(answer: ApplyAnswer, count: number): ChangeOutcome[] {
  const all = (outcome: ChangeOutcome) => Array.from({ length: count }, () => outcome);
  if (!answer.success) {
    const error = answer.error ?? 'The apply failed.';
    return error === STALE_REVISION || error.startsWith(PROTECTION_BLOCKED)
      ? all({ status: 'notApplied', reason: error })
      : all({ status: 'unknown', reason: error });
  }
  const result = scriptResultOf(answer.result);
  if (!result) return all({ status: 'unknown', reason: NO_ANSWER_TEXT });
  return Array.from({ length: count }, (_, index): ChangeOutcome => {
    if (index < result.done.length) return countOutcome(result.done[index]!);
    if (result.error === undefined) return { status: 'unknown', reason: NO_ANSWER_TEXT };
    if (index === result.done.length) return thrownOutcome(result.error, result.name);
    return { status: 'notApplied', reason: NOT_SENT_TEXT };
  });
}
