import { describe, expect, it } from 'bun:test';
import { generateAggregateText, generateNestedText } from '@shared/providers/sql/sqlGenerate';
import { formatSqlCell, zoneWallText } from '@sidecar/dataTransfer/generate/sqlRowGenerator';
import {
  checkCountOf,
  generationFactsOf,
  typeOfColumn
} from '@sidecar/providers/clickhouse/transfer/clickhouseGenerateFacts';

/**
 * ClickHouse's generation facts as pure mapping: the types under their wrappers with the session's
 * zone, the CHECK count of a CREATE text, generation's own refusals, and the wall clock of a real
 * instant, which never falls in an hour a clock change skips. The live reads are in
 * `tests/integration/providers/clickhouse/transfer/clickhouseGenerateFacts.integration.test.ts`.
 */

describe('typeOfColumn', () => {
  it('parses under Nullable, LowCardinality and SimpleAggregateFunction, keeping the text', () => {
    expect(typeOfColumn('Nullable(Int32)', 'UTC')).toMatchObject({
      kind: 'integer',
      text: 'Nullable(Int32)'
    });
    expect(typeOfColumn('LowCardinality(Nullable(String))', 'UTC').kind).toBe('text');
    expect(typeOfColumn('SimpleAggregateFunction(sum, UInt64)', 'UTC')).toMatchObject({
      kind: 'integer',
      max: '18446744073709551615'
    });
  });

  it('gives a DateTime with no zone the session zone, and keeps a zone of its own', () => {
    expect(typeOfColumn('DateTime', 'Europe/Kyiv').timeZone).toBe('Europe/Kyiv');
    expect(typeOfColumn('Nullable(DateTime64(3))', 'Europe/Kyiv').timeZone).toBe('Europe/Kyiv');
    expect(typeOfColumn("DateTime('Asia/Tokyo')", 'Europe/Kyiv').timeZone).toBe('Asia/Tokyo');
    expect(typeOfColumn('Date', 'Europe/Kyiv').timeZone).toBeUndefined();
  });
});

describe('checkCountOf', () => {
  it('counts the CHECK constraints and not an ASSUME constraint', () => {
    expect(
      checkCountOf(
        "CREATE TABLE d.t (`id` UInt32, `v` String, CONSTRAINT no_boom CHECK v != 'boom', " +
          'CONSTRAINT `two words` CHECK id > 0, CONSTRAINT same ASSUME id = id) ENGINE = MergeTree'
      )
    ).toBe(2);
    expect(checkCountOf('CREATE TABLE d.t (`id` UInt32) ENGINE = Memory')).toBe(0);
  });
});

describe('generationFactsOf', () => {
  it('gives the sorting key, no unique or foreign key, and refusals in generation words', () => {
    const facts = generationFactsOf(
      [
        { name: 'id', type: 'UInt32', defaultKind: '', inKey: true },
        { name: 'tags', type: 'Array(String)', defaultKind: '', inKey: false },
        { name: 'm', type: 'Map(String, UInt64)', defaultKind: 'DEFAULT', inKey: false },
        { name: 'agg', type: 'AggregateFunction(sum, UInt64)', defaultKind: '', inKey: false },
        { name: 'calc', type: 'Array(UInt8)', defaultKind: 'MATERIALIZED', inKey: false },
        { name: 'at', type: 'DateTime', defaultKind: '', inKey: false }
      ],
      'Europe/Kyiv',
      'CREATE TABLE d.t (...) ENGINE = MergeTree'
    );
    expect(facts).toMatchObject({
      uniqueKeys: [],
      foreignKeys: [],
      checkCount: 0,
      maxima: {},
      sortingKey: ['id']
    });
    expect(facts.refusals).toEqual({
      tags: generateNestedText('tags', 'Array(String)'),
      m: generateNestedText('m', 'Map(String, UInt64)'),
      agg: generateAggregateText('agg')
    });
    expect(facts.types['at']?.timeZone).toBe('Europe/Kyiv');
  });
});

describe('the wall clock of a real instant', () => {
  it('skips the hour a clock change skips (Kyiv, 2026-03-29 03:00 to 04:00)', () => {
    expect(zoneWallText(new Date('2026-03-29T00:59:59Z'), 'Europe/Kyiv')).toBe(
      '2026-03-29 02:59:59'
    );
    expect(zoneWallText(new Date('2026-03-29T01:00:00Z'), 'Europe/Kyiv')).toBe(
      '2026-03-29 04:00:00'
    );
    // Every minute of the day maps to a wall clock outside the skipped hour.
    for (let minute = 0; minute < 24 * 60; minute++) {
      const wall = zoneWallText(new Date(Date.UTC(2026, 2, 28, 22, minute)), 'Europe/Kyiv');
      expect(wall?.slice(11, 13)).not.toBe('03');
    }
    expect(zoneWallText(new Date(0), 'No/Such_Zone')).toBeNull();
  });

  it('writes a ClickHouse DateTime in its zone with the fraction, and UTC with no zone', () => {
    const at = new Date('2026-07-01T12:00:00.123Z');
    expect(formatSqlCell(typeOfColumn('DateTime', 'Asia/Tokyo'), at, 'clickhouse')).toBe(
      '2026-07-01 21:00:00'
    );
    expect(
      formatSqlCell(typeOfColumn("DateTime64(6, 'Europe/Kyiv')", 'UTC'), at, 'clickhouse')
    ).toBe('2026-07-01 15:00:00.123000');
    expect(formatSqlCell(typeOfColumn('DateTime', 'No/Such_Zone'), at, 'clickhouse')).toBe(
      '2026-07-01 12:00:00'
    );
  });
});
