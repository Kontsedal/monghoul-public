/**
 * The step panel's rows and conditions: which rows a step gets, a value split
 * from its words, and a MongoDB condition printed in the shell's style.
 */
import {
  commandParts,
  keyRowsOf,
  SHELL_LINE_CHARS,
  shellLinesOf,
  shellText
} from '@renderer/results/views/explainView/planModel/planPanel';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { describe, expect, it } from 'vitest';

const step = (metrics: PlanNode['metrics'], more: Partial<PlanNode> = {}): PlanNode =>
  ({
    id: '0',
    kind: 'COLLSCAN',
    children: [],
    metrics,
    conditions: [],
    extras: [],
    ...more
  }) as PlanNode;

describe('the rows a step gets', () => {
  it('splits the examined ratio from its number, and keeps a returned 0', () => {
    const rows = keyRowsOf(
      step(
        { selfMs: 2390, share: 1, rowsActual: 40, rowsRead: 1_842_006, keysRead: 0 },
        { approximate: true }
      ),
      'mongodb'
    );
    expect(rows).toEqual([
      { label: 'Self time', value: '~2,390 ms', share: 1 },
      { label: 'Returned', value: '40' },
      {
        key: 'examined',
        label: 'Docs examined',
        value: '1,842,006',
        words: '46,050 examined for each one returned'
      }
    ]);
    // Keys examined 0 is no row: it is not the point. A returned 0 is.
    const none = keyRowsOf(step({ rowsActual: 0, rowsRead: 500 }), 'mongodb');
    expect(none).toEqual([
      { label: 'Returned', value: '0' },
      { key: 'examined', label: 'Docs examined', value: '500', words: 'none returned' }
    ]);
  });

  it('gives a SQL step its rows read and kept, and the estimate in words', () => {
    const rows = keyRowsOf(
      step({
        selfMs: 4.61,
        share: 0.46,
        rowsActual: 12,
        rowsRead: 2400,
        rowsEstimated: 144,
        misestimate: { factor: 12, direction: 'over' }
      }),
      'postgresql'
    );
    expect(rows).toEqual([
      { label: 'Self time', value: `${'4.61'} ms`, share: 0.46 },
      { key: 'examined', label: 'Rows read', value: '2,400', words: '12 kept' },
      { key: 'estimate', label: 'Est. rows', value: '144', words: '12 times more than came' }
    ]);
    expect(keyRowsOf(step({ loops: 0 }), 'postgresql')).toEqual([
      { label: 'Self time', value: 'never ran' }
    ]);
  });
});

describe("a MongoDB condition in the shell's style", () => {
  it('prints a short condition on one line, with bare keys and quoted strings', () => {
    const lines = shellLinesOf('{"status":{"$eq":"refunded"}}');
    expect(lines && shellText(lines)).toBe("{ status: { $eq: 'refunded' } }");
    expect(lines?.[0]?.filter((token) => token.kind === 'key').map((t) => t.text)).toEqual([
      'status',
      '$eq'
    ]);
    expect(shellText(shellLinesOf('{"a.b":1,"it\'s":true,"n":null}') ?? [])).toBe(
      `{ 'a.b': 1, ${JSON.stringify("it's")}: true, n: null }`
    );
  });

  it('prints a long condition over lines, each within the panel', () => {
    const text = JSON.stringify({
      placedAt: ['[new Date(1767225600000), new Date(9223372036854775807)]'],
      status: { $in: ['shipped', 'delivered', 'returned'] }
    });
    const lines = shellLinesOf(text) ?? [];
    const printed = shellText(lines);
    expect(printed.split('\n').length).toBeGreaterThan(1);
    expect(printed.startsWith('{\n  placedAt: [')).toBe(true);
    // The value is the same value: the shell text runs back to it.
    expect(new Function(`return (${printed})`)()).toEqual(JSON.parse(text));
    for (const line of printed.split('\n')) {
      if (!line.includes("'[new Date")) expect(line.length).toBeLessThanOrEqual(SHELL_LINE_CHARS);
    }
  });

  it('gives no lines for a text that is no JSON, so the server text shows', () => {
    expect(shellLinesOf("(status = 'paid'::text)")).toBeUndefined();
  });
});

describe("a command's parts", () => {
  it('keeps the object argument of a call whole, and leaves SQL alone', () => {
    expect(commandParts(`db.collection('orders').createIndex({"status":1})`)).toEqual({
      head: "db.collection('orders').createIndex(",
      arg: '{"status":1}',
      tail: ')'
    });
    expect(
      commandParts(
        `db.runCommand({ collMod: 'orders', index: { name: 'status_1', hidden: false } })`
      )?.arg
    ).toBe("{ collMod: 'orders', index: { name: 'status_1', hidden: false } }");
    expect(commandParts('CREATE INDEX ON sales.orders (status)')).toBeUndefined();
  });
});

describe('a BSON value in a condition', () => {
  /** The printed condition on one line: a long one goes over lines in the panel. */
  const printed = (json: string) => shellText(shellLinesOf(json) ?? []).replace(/\n\s*/g, ' ');

  it('prints an Extended JSON wrapper as the constructor the query tab runs', () => {
    expect(printed('{"d":{"$eq":{"$date":"2026-01-01T00:00:00Z"}}}')).toBe(
      '{ d: { $eq: new Date("2026-01-01T00:00:00Z") } }'
    );
    expect(printed('{"_id":{"$eq":{"$oid":"507f1f77bcf86cd799439011"}}}')).toBe(
      '{ _id: { $eq: ObjectId("507f1f77bcf86cd799439011") } }'
    );
    expect(
      printed('{"name":{"$regex":{"$regularExpression":{"pattern":"^a","options":"i"}}}}')
    ).toBe('{ name: { $regex: /^a/i } }');
    expect(printed('{"n":{"$gt":{"$numberLong":"9007199254740993"}}}')).toBe(
      '{ n: { $gt: Long("9007199254740993") } }'
    );
    expect(printed('{"k":{"$lt":{"$maxKey":1}}}')).toBe('{ k: { $lt: MaxKey() } }');
  });

  it('keeps an ordinary operator, also one key that starts with $', () => {
    expect(printed('{"status":{"$eq":"refunded"}}')).toBe("{ status: { $eq: 'refunded' } }");
    expect(printed('{"name":{"$regex":"a","$options":"i"}}')).toBe(
      "{ name: { $regex: 'a', $options: 'i' } }"
    );
    expect(printed('{"$and":[{"a":1}]}')).toBe('{ $and: [{ a: 1 }] }');
  });
});
