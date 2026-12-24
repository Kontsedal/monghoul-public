import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { sqliteHostCommand } from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import { sqliteCell } from '@sidecar/providers/sqlite/host/sqliteValues';
import {
  classifyStatement,
  firstKeyword
} from '@sidecar/providers/sqlite/statements/sqliteClassify';

describe('sqliteCell', () => {
  it('keeps each storage class and the exact text of a 64-bit integer', () => {
    expect(sqliteCell(null)).toEqual({ kind: 'null' });
    expect(sqliteCell(9007199254740993n)).toEqual({ kind: 'integer', text: '9007199254740993' });
    expect(sqliteCell(-1n)).toEqual({ kind: 'integer', text: '-1' });
    expect(sqliteCell(0.1)).toEqual({ kind: 'real', text: '0.1' });
    expect(sqliteCell(Number.POSITIVE_INFINITY)).toEqual({ kind: 'real', text: 'Infinity' });
    expect(sqliteCell('héllo')).toEqual({ kind: 'text', text: 'héllo' });
    expect(sqliteCell(new Uint8Array([0, 255, 16]))).toEqual({
      kind: 'blob',
      hex: '00ff10',
      bytes: 3
    });
  });

  it('cuts a text at the limit on a character boundary, and a blob at the limit', () => {
    // 'é' is two UTF-8 bytes: a limit of 3 keeps one 'é' whole and drops the split second one.
    expect(sqliteCell('éé', 3)).toEqual({ kind: 'text', text: 'é', cut: true, bytes: 4 });
    expect(sqliteCell('abc', 3)).toEqual({ kind: 'text', text: 'abc' });
    expect(sqliteCell(new Uint8Array([1, 2, 3, 4]), 2)).toEqual({
      kind: 'blob',
      hex: '0102',
      bytes: 4,
      cut: true
    });
  });
});

describe('classifyStatement', () => {
  const tx = (p2: number) => [
    { opcode: 'Init', p2: 0 },
    { opcode: 'Transaction', p2 }
  ];

  it('reads the Transaction opcode: 1 writes, 0 reads', () => {
    expect(classifyStatement('insert into t values (1)', tx(1))).toBe('write');
    expect(classifyStatement('pragma user_version = 3', tx(1))).toBe('write');
    expect(classifyStatement('select * from t', tx(0))).toBe('read');
    expect(classifyStatement('select 1', [{ opcode: 'Init', p2: 0 }])).toBe('read');
  });

  it('classes the statements with no Transaction opcode by opcode or keyword', () => {
    expect(classifyStatement('pragma journal_mode = wal', [{ opcode: 'JournalMode', p2: 0 }])).toBe(
      'write'
    );
    // A JournalMode whose p3 is -1 only reads the mode.
    expect(
      classifyStatement('pragma journal_mode', [{ opcode: 'JournalMode', p2: 1, p3: -1n }])
    ).toBe('read');
    expect(
      classifyStatement('pragma journal_mode = delete', [{ opcode: 'JournalMode', p2: 1, p3: 0 }])
    ).toBe('write');
    expect(classifyStatement('vacuum', [{ opcode: 'Vacuum', p2: 0 }])).toBe('write');
    expect(classifyStatement('reindex', [])).toBe('write');
    expect(classifyStatement(' -- a note\n begin', [])).toBe('transaction');
    expect(classifyStatement('/* x */ COMMIT', [])).toBe('transaction');
    expect(classifyStatement("attach 'x.db' as x", [])).toBe('attach');
    expect(classifyStatement('detach x', [])).toBe('attach');
  });

  it('never sees an EXPLAIN statement, because SQLite refuses an EXPLAIN of one', () => {
    // The host classes `sql` by preparing `EXPLAIN ${sql}`, so the prepare throws first.
    const database = new Database(':memory:');
    try {
      for (const sql of [
        'EXPLAIN SELECT 1',
        'EXPLAIN QUERY PLAN SELECT 1',
        '/* x */ explain select 1'
      ]) {
        expect(firstKeyword(sql)).toBe('EXPLAIN');
        expect(() => database.prepare(`EXPLAIN ${sql}`)).toThrow('syntax error');
      }
    } finally {
      database.close();
    }
  });

  it('finds the first keyword past spaces and comments', () => {
    expect(firstKeyword('  -- one\n/* two */ select 1')).toBe('SELECT');
    expect(firstKeyword('"t"')).toBe('');
    expect(firstKeyword('-- only a comment')).toBe('');
  });
});

describe('sqliteHostCommand', () => {
  it('runs a source entry with Bun, and the compiled binary alone', () => {
    expect(sqliteHostCommand('C:/app/src/sidecar/index.ts', 'C:/bun/bun.exe')).toEqual([
      'C:/bun/bun.exe',
      'C:/app/src/sidecar/index.ts'
    ]);
    expect(sqliteHostCommand('B:/~BUN/root/monghoul-server', 'C:/app/monghoul-server.exe')).toEqual(
      ['C:/app/monghoul-server.exe']
    );
  });
});
