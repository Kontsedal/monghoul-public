/**
 * The staged apply's script and its answer (`stagedApplyCodegen.ts`): the filter entry of each
 * old value, the order and the text of the statements, the script's control flow run against a
 * fake `db`, and the status of each change. `tests/integration/query/stagedApply.integration.test.ts` runs the
 * same script against a real server.
 */

import {
  createMongoDraft,
  type MongoDraftChange,
  type MongoEditDraft,
  type MongoStaged,
  orderedChanges,
  type ReadValue,
  stageDeletes,
  stageFieldEdit
} from '@renderer/results/values/mongoEditDraft';
import {
  CONFLICT_TEXT,
  changeStatement,
  NO_ANSWER_TEXT,
  NOT_SENT_TEXT,
  oldValueFilter,
  parseApplyAnswer,
  stagedApplyScript
} from '@renderer/results/values/stagedApplyCodegen';
import type { ExactTypeMark } from '@shared/types';
import { STALE_REVISION } from '@shared/writeConfirmation';
import { describe, expect, it } from 'vitest';

const NA = '$not: { $type: "array" }';
const value = (v: unknown, mark?: ExactTypeMark): ReadValue =>
  mark ? { kind: 'value', value: v, mark } : { kind: 'value', value: v };
const mark = (type: ExactTypeMark['type'], digits?: string): ExactTypeMark =>
  digits === undefined ? { path: [0, 'v'], type } : { path: [0, 'v'], type, value: digits };

describe('oldValueFilter', () => {
  it.each([
    ['absent', { kind: 'absent' } as ReadValue, '{ $exists: false }'],
    ['null', value(null), `{ $type: "null", ${NA} }`],
    ['BSON undefined', value(null, mark('undefined')), `{ $type: "undefined", ${NA} }`],
    [
      'a whole-number double',
      value(5, mark('double')),
      `{ $eq: Double(5), $type: "double", ${NA} }`
    ],
    [
      'an unmarked whole number (Int32)',
      value(5),
      `{ $eq: 5, $type: ["int", "long", "double"], ${NA} }`
    ],
    [
      'a Long shown as a number',
      value(5, mark('long', '5')),
      `{ $eq: Long("5"), $type: "long", ${NA} }`
    ],
    [
      'a Long past 2^53',
      value({ $numberLong: '9007199254740993' }),
      `{ $eq: Long("9007199254740993"), $type: "long", ${NA} }`
    ],
    [
      'a Decimal128',
      value({ $numberDecimal: '1.10' }),
      `{ $eq: Decimal128("1.10"), $type: "decimal", ${NA} }`
    ],
    [
      'a date',
      value({ $date: '2024-01-01T00:00:00Z' }),
      `{ $eq: new Date("2024-01-01T00:00:00Z"), ${NA} }`
    ],
    [
      'a date before 1970',
      value({ $date: { $numberLong: '-1000' } }),
      `{ $eq: new Date(-1000), ${NA} }`
    ],
    [
      'a date out of a JavaScript Date',
      value({ $date: { $numberLong: '9000000000000000' } }),
      `{ $type: "date", ${NA} }`
    ],
    ['a string', value('A1'), `{ $eq: "A1", $type: "string", ${NA} }`],
    ['an empty string', value(''), `{ $eq: "", $type: "string", ${NA} }`],
    [
      'a string that reads as a pattern',
      value('^a.*"b'),
      `{ $eq: "^a.*\\"b", $type: "string", ${NA} }`
    ],
    ['a boolean', value(false), `{ $eq: false, ${NA} }`],
    ['a fraction', value(2.5), `{ $eq: Double(2.5), $type: "double", ${NA} }`],
    [
      'an ObjectId',
      value({ $oid: '507f1f77bcf86cd799439011' }),
      `{ $eq: ObjectId("507f1f77bcf86cd799439011"), ${NA} }`
    ],
    [
      'a UUID as binary subtype 4',
      value({ $binary: { base64: 'EjRWeBI0EjQSNBI0VniQEg==', subType: '04' } }),
      `{ $eq: BinData(4, "EjRWeBI0EjQSNBI0VniQEg=="), $type: "binData", ${NA} }`
    ],
    [
      'a UUID wrapper',
      value({ $uuid: '12345678-1234-1234-1234-123456789012' }),
      `{ $eq: UUID("12345678-1234-1234-1234-123456789012"), $type: "binData", ${NA} }`
    ],
    [
      'other binary',
      value({ $binary: { base64: 'AAE=', subType: '80' } }),
      `{ $eq: BinData(128, "AAE="), $type: "binData", ${NA} }`
    ],
    [
      'a Timestamp',
      value({ $timestamp: { t: 1700000000, i: 3 } }),
      `{ $eq: Timestamp({ t: 1700000000, i: 3 }), $type: "timestamp", ${NA} }`
    ],
    [
      'a regex',
      value({ $regularExpression: { pattern: 'a.c', options: 'im' } }),
      `{ $eq: new RegExp("a.c", "im"), $type: "regex", ${NA} }`
    ],
    [
      'a regex with an option JavaScript has not',
      value({ $regularExpression: { pattern: 'a c', options: 'x' } }),
      `{ $type: "regex", ${NA} }`
    ],
    [
      'a regex whose pattern JavaScript writes another way',
      value({ $regularExpression: { pattern: 'a/b', options: '' } }),
      `{ $type: "regex", ${NA} }`
    ],
    [
      'a regex read with an escaped slash',
      value({ $regularExpression: { pattern: 'a\\/b', options: 'i' } }),
      `{ $type: "regex", ${NA} }`
    ],
    ['MinKey', value({ $minKey: 1 }), `{ $type: "minKey", ${NA} }`],
    ['MaxKey', value({ $maxKey: 1 }), `{ $type: "maxKey", ${NA} }`],
    ['NaN', value({ $numberDouble: 'NaN' }), `{ $eq: Double(NaN), $type: "double", ${NA} }`],
    [
      'Infinity',
      value({ $numberDouble: '-Infinity' }),
      `{ $eq: Double(-Infinity), $type: "double", ${NA} }`
    ],
    ['negative zero', value(0, mark('negZero')), `{ $eq: Double(-0), $type: "double", ${NA} }`],
    [
      'negative zero as a wrapper',
      value({ $numberDouble: '-0.0' }),
      `{ $eq: Double(-0), $type: "double", ${NA} }`
    ],
    ['a symbol', value({ $symbol: 'sym' }), `{ $eq: "sym", $type: "symbol", ${NA} }`],
    [
      'code',
      value({ $code: 'function () { return "x"; }' }),
      `{ $eq: Code("function () { return \\"x\\"; }"), $type: "javascript", ${NA} }`
    ],
    ['an undefined wrapper', value({ $undefined: true }), `{ $type: "undefined", ${NA} }`],
    [
      'a one-key `$` sub-document',
      value({ $foo: 1 }, mark('literalKey')),
      `{ $type: "object", ${NA} }`
    ],
    ['an unknown wrapper', value({ $bar: 1 }), `{ $exists: true, ${NA} }`]
  ])('%s', (_name, read, expected) => {
    expect(oldValueFilter(read)).toBe(expected);
  });

  it('a mark that no longer holds the value is not read', () => {
    // A `double` mark on a fraction: the value is not the one the mark was read with.
    expect(oldValueFilter(value(2.5, mark('double')))).toBe(
      `{ $eq: Double(2.5), $type: "double", ${NA} }`
    );
  });

  it('an object matches by `$eq` and an array by `$eq` and its size', () => {
    expect(oldValueFilter(value({ a: 1, b: { $oid: '507f1f77bcf86cd799439011' } }))).toBe(
      `{ $eq: {\n    a: 1,\n    b: ObjectId("507f1f77bcf86cd799439011")\n  }, ${NA} }`
    );
    expect(oldValueFilter(value([1, 'x']))).toBe('{ $eq: [\n    1,\n    "x"\n  ], $size: 2 }');
  });
});

const staged = (result: MongoStaged): MongoEditDraft => {
  if (!result.ok) throw new Error(result.reason);
  return result.draft;
};

const DRAFT = (() => {
  let draft = createMongoDraft({
    generation: 'op-1',
    connectionId: 'c1',
    dbName: 'shop',
    collection: 'orders',
    configRevision: 1
  });
  draft = staged(
    stageFieldEdit(draft, {
      documentId: { $oid: '507f1f77bcf86cd799439011' },
      editPath: 'items[0].sku',
      before: value('A1'),
      after: { value: 'B2', type: 'string' }
    })
  );
  draft = staged(stageDeletes(draft, [{ _id: 'gone', name: 'x' }]));
  draft = staged(
    stageFieldEdit(draft, {
      documentId: { $oid: '507f1f77bcf86cd799439011' },
      editPath: 'qty',
      before: value(5, mark('double')),
      after: { value: '7', type: 'long' }
    })
  );
  draft = staged(
    stageFieldEdit(draft, {
      documentId: 3,
      editPath: 'note',
      before: { kind: 'absent' },
      after: { value: null, type: 'null' }
    })
  );
  return draft;
})();

describe('changeStatement and stagedApplyScript', () => {
  it('writes one statement for each change, the deletes first', () => {
    const statements = orderedChanges(DRAFT).map((change) => changeStatement('orders', change));
    expect(statements).toEqual([
      `db.collection('orders').deleteOne({ _id: "gone" })`,
      `db.collection('orders').updateOne({ _id: ObjectId("507f1f77bcf86cd799439011"), "items.0.sku": { $eq: "A1", $type: "string", ${NA} }, "qty": { $eq: Double(5), $type: "double", ${NA} } }, { $set: { "items.0.sku": "B2", "qty": Long("7") } })`,
      `db.collection('orders').updateOne({ _id: 3, "note": { $exists: false } }, { $set: { "note": null } })`
    ]);
  });

  it('writes a collection name and a path with a quote as JSON literals', () => {
    const change: MongoDraftChange = {
      kind: 'update',
      idKey: '1',
      documentId: 1,
      fields: [
        {
          path: "o'k",
          editPath: "o'k",
          before: value('a'),
          after: { value: 'b', type: 'string' }
        }
      ]
    };
    expect(changeStatement("it's", change)).toBe(
      `db.collection("it's").updateOne({ _id: 1, "o'k": { $eq: "a", $type: "string", ${NA} } }, { $set: { "o'k": "b" } })`
    );
  });

  it('refuses a change with no `_id`', () => {
    expect(() =>
      changeStatement('orders', { kind: 'delete', idKey: 'null', documentId: null, document: {} })
    ).toThrow('A staged change has no _id');
  });

  it('records each count in order and returns them', () => {
    const changes = orderedChanges(DRAFT);
    const script = stagedApplyScript('orders', changes);
    const lines = script.split('\n');
    expect(lines[0]).toBe('const done = [];');
    expect(lines[2]).toBe(
      `  done.push((await ${changeStatement('orders', changes[0]!)}).deletedCount);`
    );
    expect(lines[3]).toBe(
      `  done.push((await ${changeStatement('orders', changes[1]!)}).matchedCount);`
    );
    expect(lines.at(-1)).toBe('return { done };');
  });
});

/**
 * The script run as the sandbox runs it, in an async body, against a fake `db` whose statements
 * answer the given counts or throw. Only the control flow is under test here; the BSON
 * constructors are stubs.
 */
async function runScript(
  script: string,
  answers: (number | Error)[]
): Promise<{ result: unknown; calls: string[] }> {
  const calls: string[] = [];
  let next = 0;
  const statement = (method: string) => async () => {
    calls.push(method);
    const answer = answers[next++];
    if (answer instanceof Error) throw answer;
    return { deletedCount: answer, matchedCount: answer };
  };
  const db = {
    collection: () => ({ deleteOne: statement('deleteOne'), updateOne: statement('updateOne') })
  };
  const stub = (...args: unknown[]) => ({ stub: args });
  const body = new Function(
    'db',
    'ObjectId',
    'Double',
    'Long',
    `return (async () => {\n${script}\n})();`
  ) as (...args: unknown[]) => Promise<unknown>;
  return { result: await body(db, stub, stub, stub), calls };
}

describe('the script against a fake db', () => {
  it('runs every statement and answers the counts', async () => {
    const script = stagedApplyScript('orders', orderedChanges(DRAFT));
    const { result, calls } = await runScript(script, [1, 0, 1]);
    expect(calls).toEqual(['deleteOne', 'updateOne', 'updateOne']);
    expect(result).toEqual({ done: [1, 0, 1] });
  });

  it('stops at the first throw and answers its message, name and code', async () => {
    const script = stagedApplyScript('orders', orderedChanges(DRAFT));
    const duplicate = Object.assign(new Error('E11000 duplicate key error'), {
      name: 'MongoServerError',
      code: 11000
    });
    const { result, calls } = await runScript(script, [1, duplicate, 1]);
    expect(calls).toEqual(['deleteOne', 'updateOne']);
    expect(result).toEqual({
      done: [1],
      error: 'E11000 duplicate key error',
      name: 'MongoServerError',
      code: 11000
    });
  });
});

describe('parseApplyAnswer', () => {
  const ok = (result: unknown) => ({ success: true, result });

  it('count 1 is applied, count 0 is a conflict', () => {
    expect(parseApplyAnswer(ok({ done: [1, 0] }), 2)).toEqual([
      { status: 'applied' },
      { status: 'notApplied', reason: CONFLICT_TEXT }
    ]);
  });

  it('a server error refuses its change, and the changes after it were not sent', () => {
    expect(
      parseApplyAnswer(
        ok({
          done: [1],
          error: 'E11000 duplicate key error',
          name: 'MongoServerError',
          code: 11000
        }),
        3
      )
    ).toEqual([
      { status: 'applied' },
      { status: 'notApplied', reason: 'E11000 duplicate key error' },
      { status: 'notApplied', reason: NOT_SENT_TEXT }
    ]);
  });

  it('a value the sandbox refused before it went out is not applied', () => {
    expect(
      parseApplyAnswer(ok({ done: [], error: 'Long: "x" is not valid', name: 'TypeError' }), 1)
    ).toEqual([{ status: 'notApplied', reason: 'Long: "x" is not valid' }]);
  });

  it('a network error or a timeout leaves its change unknown', () => {
    for (const name of [
      'MongoNetworkError',
      'MongoNetworkTimeoutError',
      'MongoServerSelectionError',
      'MongoWriteConcernError',
      'AbortError',
      ''
    ]) {
      expect(parseApplyAnswer(ok({ done: [1], error: 'connection reset', name }), 3)).toEqual([
        { status: 'applied' },
        { status: 'unknown', reason: 'connection reset' },
        { status: 'notApplied', reason: NOT_SENT_TEXT }
      ]);
    }
  });

  it('a write-protection refusal inside the script is not applied', () => {
    const error = 'Write protection blocked: updateOne on "shop.orders". Confirm it first.';
    expect(parseApplyAnswer(ok({ done: [], error, name: 'Error' }), 1)).toEqual([
      { status: 'notApplied', reason: error }
    ]);
  });

  it('a run refused for its revision or by write protection applied nothing', () => {
    const blocked = 'Write protection blocked: updateOne. This connection is write-protected.';
    for (const error of [STALE_REVISION, blocked]) {
      expect(parseApplyAnswer({ success: false, error }, 2)).toEqual([
        { status: 'notApplied', reason: error },
        { status: 'notApplied', reason: error }
      ]);
    }
  });

  it('a run that failed in another way leaves every change unknown', () => {
    expect(parseApplyAnswer({ success: false, error: 'Query timed out after 30s' }, 2)).toEqual([
      { status: 'unknown', reason: 'Query timed out after 30s' },
      { status: 'unknown', reason: 'Query timed out after 30s' }
    ]);
    expect(parseApplyAnswer({ success: false }, 1)).toEqual([
      { status: 'unknown', reason: 'The apply failed.' }
    ]);
  });

  it('an answer it cannot read leaves every change unknown', () => {
    for (const result of [undefined, null, 'x', { done: 'x' }, { done: [1, '1'] }]) {
      expect(parseApplyAnswer(ok(result), 2)).toEqual([
        { status: 'unknown', reason: NO_ANSWER_TEXT },
        { status: 'unknown', reason: NO_ANSWER_TEXT }
      ]);
    }
    // Fewer counts than changes and no error: the rest are unknown.
    expect(parseApplyAnswer(ok({ done: [1] }), 2)).toEqual([
      { status: 'applied' },
      { status: 'unknown', reason: NO_ANSWER_TEXT }
    ]);
  });
});
