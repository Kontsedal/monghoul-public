import { describe, expect, it } from 'bun:test';
import { deniedReadSetting } from '@shared/providers/clickhouse/clickhouseSettingsPolicy';
import { readSettings } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import { readSettingsClauses } from '@sidecar/providers/clickhouse/statements/clickhouseSettingsClause';
import { lexClickhouse } from '@sidecar/providers/clickhouse/statements/clickhouseTokens';

/**
 * A read's own SETTINGS: the reader takes each `name = value` pair at any depth, and the policy
 * refuses the names the app keeps, so the app's URL settings stay in force.
 */

const clauses = (text: string) => {
  const lexed = lexClickhouse(text);
  if (!lexed.ok) throw new Error(lexed.message);
  return readSettingsClauses(lexed.tokens);
};

describe('readSettingsClauses', () => {
  it.each([
    ['SELECT 1 SETTINGS max_threads = 1', ['max_threads']],
    [
      "SELECT 1 SETTINGS max_threads = 2, join_algorithm = 'hash,grace'",
      ['max_threads', 'join_algorithm']
    ],
    ['SELECT 1 SETTINGS a = -1, b = +2.5, c = true', ['a', 'b', 'c']],
    [
      "SELECT 1 SETTINGS additional_table_filters = {'t': 'x > 1'}, l = [1, (2, 3)]",
      ['additional_table_filters', 'l']
    ],
    [
      'SELECT * FROM (SELECT 1 SETTINGS max_threads = 1) SETTINGS log_comment = $t$x$t$',
      ['max_threads', 'log_comment']
    ],
    ['WITH c AS (SELECT 1 SETTINGS a = 1) SELECT * FROM c', ['a']],
    ['SELECT 1 SETTINGS a = 1 FORMAT JSON', ['a']],
    ['SELECT 1 FORMAT JSON SETTINGS a = 1', ['a']],
    ['SELECT 1 SETTINGS a = 1 UNION ALL SELECT 2 SETTINGS b = 2', ['a', 'b']],
    ['SELECT 1 SETTINGS /* x */ a /* y */ = 1 -- z', ['a']],
    // A column named settings is not a clause.
    ['SELECT settings, x FROM t WHERE settings = 1', []],
    ["SELECT 'SETTINGS readonly = 0'", []]
  ] as const)('%p sets %p', (text, names) => {
    expect(clauses(text)).toEqual({ names: [...names], unreadable: false });
  });

  it.each([
    'SELECT 1 SETTINGS "max_threads" = 1',
    'SELECT 1 SETTINGS max_threads = {n: UInt8}',
    'SELECT 1 SETTINGS max_threads = ',
    'SELECT 1 SETTINGS max_threads = 1, ',
    'SELECT 1 SETTINGS a = [1, {n: UInt8}]',
    'SELECT 1 SETTINGS a = (1',
    // A value this reader does not end hides the pairs after it.
    'SELECT 1 SETTINGS max_threads = disk(1), readonly = 0',
    'SELECT 1 SETTINGS a = b.c, readonly = 0'
  ])('%p is unreadable', (text) => {
    expect(clauses(text).unreadable).toBe(true);
  });
});

describe('deniedReadSetting', () => {
  it('every setting the app sends on a read is denied, so a clause cannot take one over', () => {
    for (const userReadonly of [0, 2] as const) {
      for (const name of Object.keys(readSettings(userReadonly, 30_000))) {
        expect(deniedReadSetting(name), name).not.toBeNull();
      }
    }
  });

  it.each([
    'readonly',
    'ALLOW_DDL',
    'max_execution_time_leaf',
    'result_overflow_mode',
    'read_overflow_mode',
    'output_format_json_quote_decimals',
    'date_time_output_format',
    'http_wait_end_of_query',
    'http_native_compression_disable_checksumming_on_decompress',
    // A settings profile, and the filters whose SQL could read anywhere.
    'profile',
    'additional_table_filters',
    'additional_result_filter',
    // A distributed read's leaf could be cut with no error.
    'result_overflow_mode_leaf',
    'enable_http_compression',
    'wait_end_of_query',
    'format_display_secrets_in_show_and_select',
    'extremes'
  ])('%p is denied, and the text names it', (name) => {
    expect(deniedReadSetting(name)).toContain(`Monghoul sets ${name}:`);
  });

  it.each([
    'max_threads',
    'max_memory_usage',
    'max_result_rows',
    'max_rows_to_read',
    'join_algorithm',
    'use_query_cache',
    'session_timezone',
    'log_comment',
    // `url()`'s own HTTP settings.
    'http_max_tries'
  ])('%p runs as the user wrote it', (name) => {
    expect(deniedReadSetting(name)).toBeNull();
  });
});
