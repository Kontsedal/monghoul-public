import { describe, expect, it } from 'bun:test';
import { lexSqlite } from '@shared/providers/sqlite/sqliteTokens';
import { sqliteKeywordClass } from '@sidecar/providers/sqlite/statements/sqliteAnalysis';
import { classifyStatement } from '@sidecar/providers/sqlite/statements/sqliteClassify';
import {
  sqliteNameText,
  sqlitePragmaOf,
  sqlitePragmaReads
} from '@sidecar/providers/sqlite/statements/sqlitePragma';
import {
  SQLITE_REFUSALS,
  splitSqlite,
  sqliteStatementRefusal
} from '@sidecar/providers/sqlite/statements/sqliteStatements';

/**
 * What a SQLite PRAGMA does: only a PRAGMA of the read list reads, a quoted name counts as its
 * text, and the host's class sees the opcodes that write with no write `Transaction`.
 */

const statementOf = (sql: string) => {
  const split = splitSqlite(sql);
  if (!split.ok || !split.statements[0]) throw new Error('no statement');
  return split.statements[0];
};

const keywordClass = (sql: string) => sqliteKeywordClass(statementOf(sql));

describe('the PRAGMA read list', () => {
  it('a PRAGMA that writes the file or sets a setting is a write, whatever its form', () => {
    for (const sql of [
      'PRAGMA optimize',
      'PRAGMA optimize(0x10002)',
      'PRAGMA wal_checkpoint',
      'PRAGMA wal_checkpoint(TRUNCATE)',
      'PRAGMA incremental_vacuum',
      'PRAGMA shrink_memory',
      'PRAGMA case_sensitive_like(1)',
      'PRAGMA hard_heap_limit(1)',
      'PRAGMA foreign_keys(0)',
      'PRAGMA user_version = 3',
      'PRAGMA main.user_version(3)',
      'PRAGMA no_such_pragma'
    ]) {
      expect([sql, keywordClass(sql)]).toEqual([sql, 'write']);
    }
  });

  it('a read PRAGMA reads in any form, and a setting reads with no value', () => {
    for (const sql of [
      'PRAGMA table_info(t)',
      'PRAGMA table_info = t',
      'PRAGMA main.index_list("t")',
      'PRAGMA integrity_check(10)',
      'PRAGMA foreign_key_check',
      'PRAGMA user_version',
      'PRAGMA journal_mode',
      'PRAGMA "foreign_keys"'
    ]) {
      expect([sql, keywordClass(sql)]).toEqual([sql, 'read']);
    }
  });

  it('reads the name of a word, a quoted name and a string', () => {
    const pragma = (sql: string) => {
      const lexed = lexSqlite(sql);
      if (!lexed.ok) throw new Error('no tokens');
      return sqlitePragmaOf(lexed.tokens);
    };
    expect(pragma('PRAGMA "locking_mode"(EXCLUSIVE)')).toEqual({
      name: 'LOCKING_MODE',
      hasValue: true
    });
    expect(pragma("PRAGMA main.'mmap_size' = 0")).toEqual({ name: 'MMAP_SIZE', hasValue: true });
    expect(pragma('PRAGMA [table_info](t)')).toEqual({ name: 'TABLE_INFO', hasValue: true });
    expect(pragma('SELECT 1')).toBeNull();
    const name = lexSqlite('"a""b"');
    expect(name.ok && sqliteNameText(name.tokens[0])).toBe('a"b');
    expect(sqlitePragmaReads({ name: 'OPTIMIZE', hasValue: false })).toBe(false);
  });
});

describe('the open-PRAGMA refusal', () => {
  it('refuses a quoted name as the plain one', () => {
    for (const sql of [
      'PRAGMA locking_mode(EXCLUSIVE)',
      'PRAGMA "locking_mode"(EXCLUSIVE)',
      "PRAGMA 'writable_schema' = 1",
      'PRAGMA main.[mmap_size](0)'
    ]) {
      expect([sql, sqliteStatementRefusal(statementOf(sql), 'read')]).toEqual([
        sql,
        SQLITE_REFUSALS.openPragma
      ]);
    }
    expect(sqliteStatementRefusal(statementOf('PRAGMA "locking_mode"'), 'read')).toBeNull();
  });
});

describe("the host's class", () => {
  it('an opcode that writes with no write Transaction makes a write', () => {
    const rows = (...opcodes: string[]) => opcodes.map((opcode) => ({ opcode, p2: 0 }));
    expect(classifyStatement('PRAGMA optimize', rows('Init', 'SqlExec', 'Halt'))).toBe('write');
    expect(classifyStatement('PRAGMA wal_checkpoint', rows('Init', 'Checkpoint'))).toBe('write');
    expect(classifyStatement('PRAGMA incremental_vacuum', rows('IncrVacuum'))).toBe('write');
    expect(classifyStatement('PRAGMA table_info(t)', rows('Init', 'Halt'))).toBe('read');
  });
});
