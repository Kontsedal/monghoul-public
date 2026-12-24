import { describe, expect, it } from 'bun:test';
import { WRITE_NOT_AVAILABLE_TEXT } from '@shared/providers/sql/sqlAnalysis';
import { analyzeSqliteSql } from '@sidecar/providers/sqlite/statements/sqliteAnalysis';

const analyze = (text: string, writes = false, cursorOffset = 0) =>
  analyzeSqliteSql(
    { text, requestRevision: 7, selectionStart: 0, selectionEnd: 0, cursorOffset },
    writes
  );

describe('analyzeSqliteSql', () => {
  it('allows a read, and marks a write when the profile takes none', () => {
    const [read, write] = analyze('SELECT 1; UPDATE t SET a = 1 WHERE id = 2;').statements;
    expect(read).toMatchObject({ command: 'SELECT', allowed: true });
    expect(write).toMatchObject({
      command: 'UPDATE',
      allowed: false,
      reasonCode: 'write-not-available',
      reason: WRITE_NOT_AVAILABLE_TEXT
    });
  });

  it('allows the write where writes are on, and asks a review only for a risky one', () => {
    const { statements } = analyze('UPDATE t SET a = 1 WHERE id = 2; DELETE FROM t;', true);
    expect(statements).toMatchObject([
      { command: 'UPDATE', allowed: true, requiresDestructiveReview: false },
      { command: 'DELETE', allowed: true, requiresDestructiveReview: true }
    ]);
  });

  it('refuses a transaction command and an ATTACH, also where writes are on', () => {
    const { statements } = analyze("BEGIN; ATTACH 'other.db' AS other;", true);
    for (const statement of statements) {
      expect(statement).toMatchObject({ allowed: false, reasonCode: 'refused-statement' });
    }
    expect(statements).toHaveLength(2);
  });

  it('answers the statement at the cursor, with the revision it read', () => {
    const text = 'SELECT 1; SELECT 2;';
    const analysis = analyze(text, false, text.length - 2);
    expect(analysis.requestRevision).toBe(7);
    expect(analysis.selection).toMatchObject({
      state: 'statement',
      statement: { startUtf16: text.indexOf('SELECT 2') }
    });
  });

  it('gives a diagnostic and no statement for text that does not parse', () => {
    const analysis = analyze("SELECT 'open");
    expect(analysis.statements).toEqual([]);
    expect(analysis.diagnostics).toHaveLength(1);
  });
});
