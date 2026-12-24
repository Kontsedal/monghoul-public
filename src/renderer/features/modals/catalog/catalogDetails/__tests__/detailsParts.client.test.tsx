/**
 * The shared parts of the SQL details window: the header's name and the SQL type colours.
 */
import {
  displayName,
  sqlColorType
} from '@renderer/features/modals/catalog/catalogDetails/detailsParts';
import { describe, expect, it } from 'vitest';

describe('displayName', () => {
  it('drops the quotes of a plain lower-case part, and keeps any other', () => {
    expect(displayName('"sales"."orders"')).toBe('sales.orders');
    expect(displayName('`events`.`hits`')).toBe('events.hits');
    expect(displayName('"Sales"."orders"')).toBe('"Sales".orders');
    expect(displayName('"my table"')).toBe('"my table"');
    expect(displayName('"a.b"."c"')).toBe('"a.b".c');
    expect(displayName('"a""b"')).toBe('"a""b"');
    expect(displayName('`UserEvents`')).toBe('`UserEvents`');
    expect(displayName('orders')).toBe('orders');
  });
});

describe('sqlColorType', () => {
  it("maps each engine's type words onto the type palette", () => {
    expect(sqlColorType('bigint')).toBe('long');
    expect(sqlColorType('integer')).toBe('int32');
    expect(sqlColorType('INTEGER')).toBe('int32');
    expect(sqlColorType('UInt64')).toBe('long');
    expect(sqlColorType('Nullable(UInt32)')).toBe('int32');
    expect(sqlColorType('numeric(12,2)')).toBe('decimal128');
    expect(sqlColorType('double precision')).toBe('double');
    expect(sqlColorType('timestamp with time zone')).toBe('date');
    expect(sqlColorType("DateTime64(3, 'UTC')")).toBe('date');
    expect(sqlColorType('interval')).toBe('interval');
    expect(sqlColorType('text')).toBe('string');
    expect(sqlColorType('LowCardinality(String)')).toBe('string');
    expect(sqlColorType('jsonb')).toBe('object');
    expect(sqlColorType('integer[]')).toBe('array');
    expect(sqlColorType('Array(String)')).toBe('array');
    expect(sqlColorType('uuid')).toBe('uuid');
    expect(sqlColorType('boolean')).toBe('boolean');
    expect(sqlColorType('bytea')).toBe('binary');
    expect(sqlColorType('geometry')).toBe('null');
  });
});
