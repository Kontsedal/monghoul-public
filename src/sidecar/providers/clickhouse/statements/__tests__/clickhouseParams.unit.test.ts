import { describe, expect, it } from 'bun:test';
import { requestUrl, sendRequest } from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  baseTypeOf,
  clickhouseParameterUses,
  clickhouseParamsOf,
  clickhouseParamText,
  nullableType
} from '@sidecar/providers/clickhouse/statements/clickhouseParams';
import { clickhouseNamedTargets } from '@sidecar/providers/clickhouse/statements/clickhouseScope';

/** ClickHouse's query parameters: the uses, the value text, the URL and the scope. */

describe('clickhouseParameterUses', () => {
  it("reads the names and types of ClickHouse's own lexer, and none in a string or a comment", () => {
    expect(
      clickhouseParameterUses(
        "SELECT { id : UInt64 }, {m:Map(String, UInt8)}, '{x:String}' -- {y:String}\n"
      )
    ).toEqual([
      { name: 'id', type: 'UInt64' },
      { name: 'm', type: 'Map(String, UInt8)' }
    ]);
  });
});

describe('the value text', () => {
  it('takes off LowCardinality and Nullable, and knows a NULL type', () => {
    expect(baseTypeOf('LowCardinality(Nullable(String))')).toBe('String');
    expect(baseTypeOf('Array(Nullable(String))')).toBe('Array(Nullable(String))');
    expect(nullableType('Nullable(UInt8)')).toBe(true);
    expect(nullableType('LowCardinality(Nullable(String))')).toBe(true);
    expect(nullableType('Array(Nullable(UInt8))')).toBe(false);
  });

  it('escapes a String and a FixedString; any other type goes as typed; NULL is \\N', () => {
    expect(clickhouseParamText('a\\b\tc\nd\re\0f', 'String')).toBe('a\\\\b\\tc\\nd\\re\\0f');
    expect(clickhouseParamText('x\ty', 'FixedString(3)')).toBe('x\\ty');
    expect(clickhouseParamText("it's", 'Nullable(String)')).toBe("it's");
    expect(clickhouseParamText("['a\\b']", 'Array(String)')).toBe("['a\\b']");
    expect(clickhouseParamText('18446744073709551615', 'UInt64')).toBe('18446744073709551615');
    expect(clickhouseParamText(null, 'Nullable(String)')).toBe('\\N');
  });

  it('escapes the SQL aliases of String and FixedString and an Enum, in any case', () => {
    for (const type of [
      'VARCHAR',
      'varchar(255)',
      'Nullable(TEXT)',
      'LowCardinality(Nullable(LONGTEXT))',
      'BINARY(4)',
      'national  character varying',
      "Enum8('a\\\\b' = 1)",
      "Enum('x' = 1)"
    ]) {
      expect({ type, text: clickhouseParamText('C:\\new\tx', type) }).toEqual({
        type,
        text: 'C:\\\\new\\tx'
      });
    }
    // The text \N of a Nullable alias stays text; NULL alone is \N.
    expect(clickhouseParamText('\\N', 'Nullable(TEXT)')).toBe('\\\\N');
    expect(clickhouseParamText('a\tb', 'UUID')).toBe('a\tb');
    expect(clickhouseParamText('a\tb', 'Tuple(String)')).toBe('a\tb');
  });

  it('gives the param_ entries of the bound values only, by the first use type', () => {
    expect(
      clickhouseParamsOf('SELECT {a:String}, {b:UInt8}', [
        { name: 'a', typeOid: null, text: 'x\ty' },
        { name: 'b', typeOid: null, text: '7' },
        { name: 'c', typeOid: null, text: 'not used' }
      ])
    ).toEqual({ a: 'x\\ty', b: '7' });
  });
});

describe('the URL', () => {
  it('sends each value as param_<name>, apart from the settings', () => {
    const url = new URL(
      requestUrl(
        {
          protocol: 'http',
          dialHost: '127.0.0.1',
          port: 8123,
          username: 'u',
          password: 'p',
          caPem: null,
          connectTimeoutMs: 1000
        } as never,
        {
          query: 'SELECT {a:String}',
          settings: { readonly: 2 },
          params: { a: 'x y&z' }
        }
      )
    );
    expect(url.searchParams.get('param_a')).toBe('x y&z');
    expect(url.searchParams.get('readonly')).toBe('2');
    expect(url.searchParams.get('a')).toBeNull();
  });
});

describe('a failed request', () => {
  it("never shows a value: the error is fetch's, not the URL's", async () => {
    const sentinel = 'secret-value-7f3a';
    const error = await sendRequest(
      {
        protocol: 'http',
        // A closed port: the request fails before any answer.
        dialHost: '127.0.0.1',
        port: 1,
        identityHost: '127.0.0.1',
        username: 'u',
        password: 'p',
        caPem: null,
        connectTimeoutMs: 2000
      },
      { query: 'SELECT {a:String}', params: { a: sentinel } }
    ).then(
      () => null,
      (failure: unknown) => failure as Error
    );
    expect(error).not.toBeNull();
    expect(
      `${error?.message} ${String((error as { cause?: unknown })?.cause ?? '')}`
    ).not.toContain(sentinel);
  });
});

describe('the scope', () => {
  it('an Identifier parameter can name any database: the allowlist cannot check it', () => {
    expect(clickhouseNamedTargets('SELECT * FROM {db:Identifier}.t')).toBeNull();
    expect(clickhouseNamedTargets('SELECT * FROM db.t WHERE id = {id:UInt64}')).toEqual({
      databases: ['db'],
      tableFunctions: []
    });
  });
});
