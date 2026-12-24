import { findingAction } from '@renderer/features/databaseMap/findings/findingActions';
import type { DatabaseMapFinding } from '@shared/databaseMap/databaseMap';
import { AWKWARD_NAMES, runShellCode } from '@tests/helpers/app/generatedCode';
import { describe, expect, it } from 'vitest';

const base = { collection: 'orders', hidden: false };

describe('findingAction', () => {
  it('queries the minority types of a mixed field, every number type for number', () => {
    const action = findingAction({
      ...base,
      id: 'm',
      kind: 'mixed-types',
      path: 'total',
      types: { string: 94, number: 6 },
      sampled: 100
    });
    expect(action).toEqual({
      kind: 'query',
      label: 'Show documents',
      title: 'orders: total types',
      code: "db.getCollection('orders').find({ total: { $type: ['int', 'long', 'double'] } }).limit(100)"
    });
  });

  it('quotes a nested path, and finds the documents whose reference matches nothing', () => {
    const action = findingAction({
      ...base,
      id: 'u',
      kind: 'unmatched',
      path: 'items.productId',
      relationshipId: 'r',
      target: 'products',
      tested: 32,
      matched: 30
    });
    // The button names the action only; the collection is in the row it sits on.
    expect(action).toMatchObject({ kind: 'query', label: 'Find unmatched' });
    expect(action && 'code' in action ? action.code : '').toBe(
      [
        "db.getCollection('orders').aggregate([",
        "  { $match: { 'items.productId': { $exists: true } } },",
        "  { $lookup: { from: 'products', localField: 'items.productId', foreignField: '_id', as: '_matched' } },",
        '  { $match: { _matched: { $size: 0 } } },',
        '  { $limit: 20 }',
        '])'
      ].join('\n')
    );
  });

  it('shows the rarer spellings of a name, and has no action for a long array', () => {
    const variants: DatabaseMapFinding = {
      ...base,
      id: 'c',
      kind: 'case-variants',
      path: 'createdAt',
      variants: [
        { path: 'createdAt', documents: 97 },
        { path: 'createdat', documents: 3 }
      ],
      sampled: 100
    };
    expect(findingAction(variants)).toMatchObject({
      code: "db.getCollection('orders').find({ createdat: { $exists: true } }).limit(100)"
    });
    expect(
      findingAction({
        ...base,
        id: 'a',
        kind: 'large-arrays',
        path: 'items',
        max: 412,
        median: 3,
        sampled: 100
      })
    ).toBeNull();
  });
});

describe("a PostgreSQL finding's action", () => {
  it('opens the SQL the finding carries, in a draft', () => {
    const base = { collection: 'sales.orders', hidden: false } as const;
    expect(
      findingAction({
        ...base,
        id: 'f1',
        kind: 'foreign-key-no-index',
        path: 'customer_id',
        relationshipId: 'r1',
        target: 'sales.customers',
        columns: ['customer_id'],
        sql: 'CREATE INDEX ON x;'
      })
    ).toEqual({
      kind: 'sql',
      label: 'Open CREATE INDEX',
      title: 'sales.orders: index',
      text: 'CREATE INDEX ON x;'
    });
    expect(findingAction({ ...base, id: 'f2', kind: 'no-primary-key', sql: 'ALTER x;' })).toEqual({
      kind: 'sql',
      label: 'Open ADD PRIMARY KEY',
      title: 'sales.orders: primary key',
      text: 'ALTER x;'
    });
    expect(
      findingAction({
        ...base,
        id: 'f3',
        kind: 'type-mismatch',
        relationshipId: 'r1',
        target: 'sales.customers',
        pairs: [{ column: 'code', type: 'bigint', targetColumn: 'id', targetType: 'integer' }],
        sql: 'ALTER y;'
      })
    ).toMatchObject({ kind: 'sql', label: 'Open ALTER COLUMN', text: 'ALTER y;' });
  });
});

describe('findingAction, with any name', () => {
  it.each(AWKWARD_NAMES.map((name) => [JSON.stringify(name.slice(0, 30)), name]))(
    'queries %s itself, as collection, field and lookup target',
    (_label, name) => {
      const exists = findingAction({
        id: 'n',
        kind: 'new-field',
        collection: name,
        path: name,
        documents: 1,
        sampled: 1,
        baselineSampled: 1,
        baseline: 'x',
        hidden: false
      });
      const run = runShellCode((exists as { code: string }).code);
      expect(run.collections).toEqual([name]);
      expect(Object.keys(run.calls[0]?.[0] as object)).toEqual([name]);

      const unmatched = findingAction({
        id: 'u',
        kind: 'unmatched',
        collection: name,
        path: name,
        target: name,
        relationshipId: 'r',
        tested: 1,
        matched: 0,
        hidden: false
      });
      const pipeline = runShellCode((unmatched as { code: string }).code).calls[0]?.[0] as {
        $match?: Record<string, unknown>;
        $lookup?: { from: string; localField: string };
      }[];
      expect(Object.keys(pipeline[0]?.$match ?? {})).toEqual([name]);
      expect(pipeline[1]?.$lookup).toMatchObject({ from: name, localField: name });
    }
  );
});
