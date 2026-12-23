import {
  detectResultType,
  getDefaultView,
  ResultType,
  SUPPORTED_VIEWS,
  supportsEditing,
  ViewType
} from '@renderer/results/values/resultTypes';
import { describe, expect, it } from 'vitest';

describe('detectResultType', () => {
  it('detects null as PRIMITIVE', () => {
    expect(detectResultType(null)).toBe(ResultType.PRIMITIVE);
  });

  it('detects number as COUNT_RESULT', () => {
    expect(detectResultType(42)).toBe(ResultType.COUNT_RESULT);
  });

  it('detects $numberLong as COUNT_RESULT', () => {
    expect(detectResultType({ $numberLong: '100' })).toBe(ResultType.COUNT_RESULT);
  });

  it('detects string as PRIMITIVE', () => {
    expect(detectResultType('hello')).toBe(ResultType.PRIMITIVE);
  });

  it('detects boolean as PRIMITIVE', () => {
    expect(detectResultType(true)).toBe(ResultType.PRIMITIVE);
  });

  it('detects empty array as OBJECTS_LIST', () => {
    expect(detectResultType([])).toBe(ResultType.OBJECTS_LIST);
  });

  it('detects array with _id as DOCUMENTS_LIST', () => {
    expect(detectResultType([{ _id: 'abc', name: 'test' }])).toBe(ResultType.DOCUMENTS_LIST);
  });

  it('detects array with $oid _id as DOCUMENTS_LIST', () => {
    expect(detectResultType([{ _id: { $oid: '507f1f77bcf86cd799439011' }, name: 'test' }])).toBe(
      ResultType.DOCUMENTS_LIST
    );
  });

  it('detects array without _id as OBJECTS_LIST', () => {
    expect(detectResultType([{ name: 'test' }, { name: 'test2' }])).toBe(ResultType.OBJECTS_LIST);
  });

  it('detects array of primitives as PRIMITIVES_LIST', () => {
    expect(detectResultType([1, 2, 3])).toBe(ResultType.PRIMITIVES_LIST);
  });

  it('detects delete result', () => {
    expect(detectResultType({ acknowledged: true, deletedCount: 1 })).toBe(
      ResultType.DELETE_RESULT
    );
  });

  it('detects update result', () => {
    expect(detectResultType({ acknowledged: true, matchedCount: 1, modifiedCount: 1 })).toBe(
      ResultType.UPDATE_RESULT
    );
  });

  it('detects insertOne result', () => {
    expect(
      detectResultType({ acknowledged: true, insertedId: { $oid: 'abc123def456abc123def456' } })
    ).toBe(ResultType.INSERT_ONE_RESULT);
  });

  it('detects insertMany result', () => {
    expect(detectResultType({ acknowledged: true, insertedIds: {}, insertedCount: 3 })).toBe(
      ResultType.INSERT_MANY_RESULT
    );
  });

  it('detects explain result with a planner tree', () => {
    expect(detectResultType({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } })).toBe(
      ResultType.EXPLAIN_RESULT
    );
  });

  it('takes no document with an explain-like field and no planner tree for an explain', () => {
    for (const doc of [
      { _id: 1, queryPlanner: null },
      { _id: 1, executionStats: 3 },
      { _id: 1, queryPlanner: {} },
      { _id: 1, mergeType: 'x', shards: { a: { stages: [] } } }
    ]) {
      expect(detectResultType(doc)).toBe(ResultType.SINGLE_DOCUMENT);
    }
  });

  it('detects an aggregate routed whole to one shard, with no mergeType', () => {
    expect(
      detectResultType({
        splitPipeline: null,
        shards: { sh8a: { host: 'h', queryPlanner: { winningPlan: { queryPlan: {} } } } },
        ok: 1
      })
    ).toBe(ResultType.EXPLAIN_RESULT);
  });

  it('detects a sharded aggregate explain: shards, a merge type and no stages', () => {
    expect(
      detectResultType({
        mergeType: 'mongos',
        splitPipeline: {},
        shards: {
          sh1: { stages: [{ $cursor: {} }] },
          sh2: { queryPlanner: { winningPlan: { stage: 'GROUP' } } }
        },
        ok: 1
      })
    ).toBe(ResultType.EXPLAIN_RESULT);
    // A document that only has a field named shards is no explain.
    expect(detectResultType({ _id: 'a', shards: { sh1: {} } })).toBe(ResultType.SINGLE_DOCUMENT);
  });

  it('takes no plain document with shards or stages for an explain', () => {
    // `shards` as an array, or shard values that are no explain.
    expect(detectResultType({ _id: 'a', mergeType: 'x', shards: [{ a: 1 }] })).toBe(
      ResultType.SINGLE_DOCUMENT
    );
    expect(detectResultType({ _id: 'a', mergeType: 'x', shards: { sh1: { a: 1 } } })).toBe(
      ResultType.SINGLE_DOCUMENT
    );
    // A document with a `stages` array is an explain only with an aggregate explain's stages
    // and the server's own fields: a saved pipeline stays a document.
    expect(detectResultType({ _id: 'a', stages: ['a', 'b'] })).toBe(ResultType.SINGLE_DOCUMENT);
    expect(detectResultType({ _id: 'a', stages: [{ $match: {} }] })).toBe(
      ResultType.SINGLE_DOCUMENT
    );
    expect(
      detectResultType({
        stages: [{ $cursor: {} }, { $group: {} }],
        serverInfo: { version: '8.0.15' },
        ok: 1
      })
    ).toBe(ResultType.EXPLAIN_RESULT);
  });

  it('detects single document with _id', () => {
    expect(detectResultType({ _id: 'abc', name: 'test' })).toBe(ResultType.SINGLE_DOCUMENT);
  });

  it('detects single object without _id', () => {
    expect(detectResultType({ name: 'test', value: 42 })).toBe(ResultType.SINGLE_OBJECT);
  });
});

describe('getDefaultView', () => {
  it('returns TABLE for DOCUMENTS_LIST', () => {
    expect(getDefaultView(ResultType.DOCUMENTS_LIST)).toBe(ViewType.TABLE);
  });

  it('returns VISUAL for DELETE_RESULT', () => {
    expect(getDefaultView(ResultType.DELETE_RESULT)).toBe(ViewType.VISUAL);
  });

  it('returns ADVANCED_EXPLAIN for EXPLAIN_RESULT', () => {
    expect(getDefaultView(ResultType.EXPLAIN_RESULT)).toBe(ViewType.ADVANCED_EXPLAIN);
  });

  it('returns RAW for PRIMITIVES_LIST', () => {
    expect(getDefaultView(ResultType.PRIMITIVES_LIST)).toBe(ViewType.RAW);
  });
});

describe('supportsEditing', () => {
  it('supports editing for DOCUMENTS_LIST', () => {
    expect(supportsEditing(ResultType.DOCUMENTS_LIST)).toBe(true);
  });

  it('supports editing for SINGLE_DOCUMENT', () => {
    expect(supportsEditing(ResultType.SINGLE_DOCUMENT)).toBe(true);
  });

  it('does not support editing for OBJECTS_LIST', () => {
    expect(supportsEditing(ResultType.OBJECTS_LIST)).toBe(false);
  });

  it('does not support editing for DELETE_RESULT', () => {
    expect(supportsEditing(ResultType.DELETE_RESULT)).toBe(false);
  });
});

describe('SUPPORTED_VIEWS', () => {
  it('DOCUMENTS_LIST supports TABLE, TREE, RAW, CHART', () => {
    expect(SUPPORTED_VIEWS[ResultType.DOCUMENTS_LIST]).toEqual([
      ViewType.TABLE,
      ViewType.TREE,
      ViewType.RAW,
      ViewType.CHART
    ]);
  });

  it('EXPLAIN_RESULT supports ADVANCED_EXPLAIN and RAW', () => {
    expect(SUPPORTED_VIEWS[ResultType.EXPLAIN_RESULT]).toEqual([
      ViewType.ADVANCED_EXPLAIN,
      ViewType.RAW
    ]);
  });
});
