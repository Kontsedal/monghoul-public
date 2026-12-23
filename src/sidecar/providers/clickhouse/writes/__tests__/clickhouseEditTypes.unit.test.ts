import { describe, expect, it } from 'bun:test';
import {
  columnTypeFacts,
  EDIT_ENGINES,
  engineColumns
} from '@sidecar/providers/clickhouse/writes/clickhouseEditTypes';

/**
 * What the grid may edit in a ClickHouse table: the engines, the columns an engine reads, and each
 * type's facts.
 */

describe('the edit engines', () => {
  it('takes the MergeTree family, Replicated and Shared too; nothing else', () => {
    for (const engine of [
      'MergeTree',
      'ReplacingMergeTree',
      'CollapsingMergeTree',
      'VersionedCollapsingMergeTree',
      'SummingMergeTree',
      'AggregatingMergeTree',
      'ReplicatedMergeTree',
      'SharedReplacingMergeTree'
    ]) {
      expect(EDIT_ENGINES.test(engine), engine).toBe(true);
    }
    for (const engine of ['Memory', 'Log', 'View', 'MaterializedView', 'Distributed', 'Buffer']) {
      expect(EDIT_ENGINES.test(engine), engine).toBe(false);
    }
  });
});

describe('the columns an engine reads', () => {
  const cols = [
    { name: 'id', type: 'UInt32', inSortingKey: true },
    { name: 'ver', type: 'UInt64', inSortingKey: false },
    { name: 'sign', type: 'Int8', inSortingKey: false },
    { name: 'total', type: 'UInt64', inSortingKey: false },
    { name: 'label', type: 'String', inSortingKey: false }
  ];
  const of = (engine: string, full: string) => engineColumns(engine, full, cols);

  it('names a version, a sign, and the summed columns', () => {
    expect(of('MergeTree', 'MergeTree ORDER BY id')).toEqual(new Set());
    expect(of('ReplacingMergeTree', 'ReplacingMergeTree(ver) ORDER BY id')).toEqual(
      new Set(['ver'])
    );
    expect(of('ReplacingMergeTree', 'ReplacingMergeTree ORDER BY id')).toEqual(new Set());
    expect(of('CollapsingMergeTree', 'CollapsingMergeTree(sign) ORDER BY id')).toEqual(
      new Set(['sign'])
    );
    expect(
      of('VersionedCollapsingMergeTree', 'VersionedCollapsingMergeTree(sign, ver) ORDER BY id')
    ).toEqual(new Set(['sign', 'ver']));
    // With no list, every number column out of the key is summed.
    expect(of('SummingMergeTree', 'SummingMergeTree ORDER BY id')).toEqual(
      new Set(['ver', 'sign', 'total'])
    );
    expect(of('SummingMergeTree', 'SummingMergeTree((total, ver)) ORDER BY id')).toEqual(
      new Set(['total', 'ver'])
    );
    expect(
      of(
        'ReplicatedReplacingMergeTree',
        "ReplicatedReplacingMergeTree('/clickhouse/tables/{shard}/t', '{replica}', ver) ORDER BY id"
      )
    ).toEqual(new Set(['ver']));
  });

  it('refuses arguments that do not name the columns', () => {
    expect(of('ReplacingMergeTree', 'ReplacingMergeTree(nosuch) ORDER BY id')).toBeNull();
    expect(of('CollapsingMergeTree', 'CollapsingMergeTree(sign + 1) ORDER BY id')).toBeNull();
    expect(of('MergeTree', 'MergeTree(x) ORDER BY id')).toBeNull();
  });
});

describe("each type's facts", () => {
  it.each([
    ['UInt64', true, true],
    ['Nullable(Int32)', true, true],
    ['LowCardinality(Nullable(String))', true, true],
    ['Float64', true, false],
    ['BFloat16', false, false],
    ['Decimal(9, 2)', true, true],
    ['Decimal64(4)', true, true],
    ['FixedString(4)', true, true],
    ["DateTime('Europe/Berlin')", true, true],
    ["DateTime64(3, 'UTC')", true, true],
    ['Date32', true, true],
    ['UUID', true, true],
    ['IPv6', true, true],
    ['Bool', true, true],
    ['Array(String)', false, false],
    ['Map(String, UInt64)', false, false],
    ['JSON', false, false],
    ['AggregateFunction(sum, UInt64)', false, false],
    ['SimpleAggregateFunction(sum, UInt64)', false, false]
  ] as const)('%p: editable %p, key %p', (type, editable, key) => {
    expect(columnTypeFacts(type)).toMatchObject({ editable, key });
  });

  it("reads an enum's labels, with a quote and a comma in a label", () => {
    expect(columnTypeFacts("Enum8('new' = 1, 'it\\'s, old' = 2)")).toEqual({
      editable: true,
      key: true,
      enumLabels: ['new', "it's, old"]
    });
  });
});
