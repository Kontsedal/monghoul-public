import { describe, expect, it } from 'bun:test';
import { clickhouseStringLiteral } from '@shared/providers/sql/sqlFilterLiteral';
import {
  stringLiteral,
  valueLiteral
} from '@sidecar/providers/clickhouse/writes/clickhouseValueLiteral';

/**
 * ClickHouse value literals: a checked value of each key type as SQL text, and every string escaped
 * so no text leaves its quotes.
 */

describe('stringLiteral', () => {
  it('escapes the quote, the backslash and the control characters', () => {
    expect(stringLiteral("it's")).toBe("'it\\'s'");
    expect(stringLiteral('a\\b')).toBe("'a\\\\b'");
    expect(stringLiteral('a\0b\nc\rd\te\bf\fg')).toBe("'a\\0b\\nc\\rd\\te\\bf\\fg'");
    // Comment and statement marks stay inside the quotes.
    expect(stringLiteral("x'; DROP TABLE t; --")).toBe("'x\\'; DROP TABLE t; --'");
    expect(stringLiteral('*/ \\x41')).toBe("'*/ \\\\x41'");
  });
});

describe('valueLiteral', () => {
  it('writes a checked integer bare, and refuses one out of range or not a number', () => {
    expect(valueLiteral('UInt32', '42')).toBe('42');
    expect(valueLiteral('Int8', '-128')).toBe('-128');
    expect(valueLiteral('Int8', '128')).toBeNull();
    expect(valueLiteral('UInt64', '1 OR 1=1')).toBeNull();
    expect(valueLiteral('Nullable(Int32)', '7')).toBe('7');
    // A bare number past 64 bits is a Float64 on the server.
    expect(valueLiteral('UInt64', '18446744073709551615')).toBe('18446744073709551615');
    expect(valueLiteral('Int128', '18446744073709551617')).toBe(
      "CAST('18446744073709551617' AS Int128)"
    );
    expect(valueLiteral('UInt256', '1')).toBe("CAST('1' AS UInt256)");
    expect(valueLiteral('Nullable(Int256)', '-5')).toBe("CAST('-5' AS Nullable(Int256))");
  });

  it('quotes a string and casts every other key type to its own type text', () => {
    expect(valueLiteral('String', "o'k")).toBe("'o\\'k'");
    expect(valueLiteral('LowCardinality(String)', 'x')).toBe("'x'");
    expect(valueLiteral('FixedString(2)', 'abc')).toBeNull();
    expect(valueLiteral('Decimal(9, 2)', '12.50')).toBe("CAST('12.50' AS Decimal(9, 2))");
    expect(valueLiteral('Decimal(9, 2)', '1.234')).toBeNull();
    expect(valueLiteral("DateTime('UTC')", '2026-10-25 14:30:00')).toBe(
      "CAST('2026-10-25 14:30:00' AS DateTime('UTC'))"
    );
    expect(valueLiteral('Date', '2026-02-30')).toBeNull();
    expect(valueLiteral('UUID', '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f')).toBe(
      "CAST('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f' AS UUID)"
    );
    expect(valueLiteral("Enum8('a' = 1, 'b' = 2)", 'b')).toBe(
      "CAST('b' AS Enum8('a' = 1, 'b' = 2))"
    );
    expect(valueLiteral('Bool', 'true')).toBe("CAST('true' AS Bool)");
    expect(valueLiteral('IPv4', '10.0.0.1')).toBe("CAST('10.0.0.1' AS IPv4)");
  });

  it('casts a float in its own width, and refuses one out of range or not a number', () => {
    expect(valueLiteral('Float64', '1.5')).toBe("CAST('1.5' AS Float64)");
    expect(valueLiteral('Float32', '0.1')).toBe("CAST('0.1' AS Float32)");
    expect(valueLiteral('Nullable(Float64)', '-inf')).toBe("CAST('-inf' AS Nullable(Float64))");
    expect(valueLiteral('Float32', '1e39')).toBeNull();
    expect(valueLiteral('Float64', "1'); DROP TABLE t; --")).toBeNull();
  });

  it('refuses a type that is no value type, and a lone surrogate', () => {
    expect(valueLiteral('Array(Int64)', '[1]')).toBeNull();
    expect(valueLiteral('String', 'a\uD800')).toBeNull();
  });
});

describe('the client filter literal writes the same string as the server', () => {
  it('clickhouseStringLiteral equals stringLiteral for quotes, backslashes and controls', () => {
    const samples = ["it's", 'a\\b', 'line\nbreak\r\ttab', 'nul\0', 'bell\b\f', 'é and 𝄞', ''];
    for (const text of samples) expect(clickhouseStringLiteral(text)).toBe(stringLiteral(text));
  });
});
