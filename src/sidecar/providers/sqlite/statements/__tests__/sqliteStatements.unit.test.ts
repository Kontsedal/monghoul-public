import { describe, expect, it } from 'bun:test';
import { lexSqlite } from '@shared/providers/sqlite/sqliteTokens';
import type { SqliteStatementClass } from '@sidecar/providers/sqlite/statements/sqliteClassify';
import {
  SQLITE_REFUSALS,
  type SqliteStatement,
  selectSqliteScript,
  selectSqliteStatement,
  splitSqlite,
  sqliteStatementRefusal,
  sqliteStatementText
} from '@sidecar/providers/sqlite/statements/sqliteStatements';

/**
 * The SQLite statement split: real semicolons only, a trigger's body kept whole, and the statement
 * at the caret or in the selection.
 */

const texts = (text: string) => {
  const split = splitSqlite(text);
  if (!split.ok) throw new Error(split.diagnostic.message);
  return split.statements.map((statement) => sqliteStatementText(text, statement));
};

describe('lexSqlite', () => {
  it('reads strings, the three name quotings, blobs, numbers and parameters as one token each', () => {
    const lexed = lexSqlite(
      `SELECT 'it''s; here', "a;""b", [c;d], \`e;f\`, X'00ff', 0x1F, 1.5e3, ?1, :name, @n, $v FROM t`
    );
    if (!lexed.ok) throw new Error(lexed.message);
    expect(lexed.tokens.filter((t) => t.kind !== 'symbol').map((t) => [t.kind, t.text])).toEqual([
      ['word', 'SELECT'],
      ['string', "'it''s; here'"],
      ['quoted', '"a;""b"'],
      ['quoted', '[c;d]'],
      ['quoted', '`e;f`'],
      ['string', "X'00ff'"],
      ['number', '0x1F'],
      ['number', '1.5e3'],
      ['parameter', '?1'],
      ['parameter', ':name'],
      ['parameter', '@n'],
      ['parameter', '$v'],
      ['word', 'FROM'],
      ['word', 't']
    ]);
  });

  it('skips comments, and names where an unclosed string, name or comment starts', () => {
    const lexed = lexSqlite('SELECT 1 -- a; note\n/* b; c */ FROM t');
    expect(lexed.ok && lexed.tokens.map((t) => t.text)).toEqual(['SELECT', '1', 'FROM', 't']);
    expect(lexSqlite("SELECT 'open")).toEqual({
      ok: false,
      message: 'This string has no closing quote.',
      at: 7
    });
    expect(lexSqlite('SELECT [open').ok).toBe(false);
    expect(lexSqlite('SELECT 1 /* open').ok).toBe(false);
  });
});

describe('splitSqlite', () => {
  it('splits at real semicolons only; a statement runs from its first token, less trailing space', () => {
    expect(texts(`SELECT ';'; SELECT "a;b" ;\n\n  -- end\nSELECT 3`)).toEqual([
      "SELECT ';'",
      'SELECT "a;b"',
      'SELECT 3'
    ]);
    expect(texts(';;  ;')).toEqual([]);
  });

  it("keeps a trigger's body whole, with CASE and END nested in it", () => {
    const trigger = `CREATE TRIGGER audit AFTER UPDATE ON t BEGIN
  UPDATE log SET n = CASE WHEN new.a > 0 THEN 1 ELSE 0 END;
  INSERT INTO log VALUES (1);
END`;
    expect(texts(`${trigger}; SELECT 1;`)).toEqual([trigger, 'SELECT 1']);
    const temp = 'CREATE TEMP TRIGGER x BEFORE DELETE ON t BEGIN DELETE FROM u; END';
    expect(texts(`${temp};CREATE TABLE z (a)`)).toEqual([temp, 'CREATE TABLE z (a)']);
  });

  it('a transaction BEGIN outside a trigger is an ordinary statement', () => {
    expect(texts('BEGIN; INSERT INTO t VALUES (1); COMMIT;')).toEqual([
      'BEGIN',
      'INSERT INTO t VALUES (1)',
      'COMMIT'
    ]);
  });

  it('moves offsets by the base for a selection inside a larger text', () => {
    const split = splitSqlite('SELECT 1', 10);
    expect(split.ok && split.statements[0]).toMatchObject({ startUtf16: 10, endUtf16: 18 });
  });
});

describe('selectSqliteStatement', () => {
  const text = 'SELECT 1;\nSELECT 2;\nSELECT 3';
  const at = (cursorOffset: number, selectionStart = cursorOffset, selectionEnd = cursorOffset) =>
    selectSqliteStatement(text, { selectionStart, selectionEnd, cursorOffset });

  it('takes the statement under the caret, or the selection when it holds one statement', () => {
    const second = at(13);
    expect(second.state === 'statement' && sqliteStatementText(text, second.statement)).toBe(
      'SELECT 2'
    );
    const selected = at(10, 10, 18);
    expect(selected.state === 'statement' && sqliteStatementText(text, selected.statement)).toBe(
      'SELECT 2'
    );
  });

  it('refuses two statements in a selection, an empty one and an unclosed string', () => {
    expect(at(0, 0, 18)).toMatchObject({ state: 'refused', reasonCode: 'MULTIPLE_STATEMENTS' });
    expect(
      selectSqliteStatement('  ', { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 })
    ).toMatchObject({
      state: 'refused',
      reasonCode: 'EMPTY_QUERY'
    });
    expect(
      selectSqliteStatement("SELECT 'x", { selectionStart: 0, selectionEnd: 0, cursorOffset: 3 })
    ).toMatchObject({ state: 'refused', reasonCode: 'PARSE_ERROR' });
  });

  it('a script takes every statement of the selection, else of the whole text', () => {
    const whole = selectSqliteScript(text, { selectionStart: 3, selectionEnd: 3, cursorOffset: 3 });
    expect(whole.ok && whole.statements.length).toBe(3);
    const part = selectSqliteScript(text, {
      selectionStart: 10,
      selectionEnd: 28,
      cursorOffset: 28
    });
    expect(part.ok && part.statements.map((s) => sqliteStatementText(text, s))).toEqual([
      'SELECT 2',
      'SELECT 3'
    ]);
  });
});

describe('sqliteStatementRefusal', () => {
  const refusal = (sql: string, statementClass: SqliteStatementClass = 'read') => {
    const split = splitSqlite(sql);
    if (!split.ok || !split.statements[0]) throw new Error('no statement');
    return sqliteStatementRefusal(split.statements[0], statementClass);
  };

  it('refuses ATTACH and transaction control by the host class', () => {
    expect(refusal("ATTACH 'x.db' AS x", 'attach')).toBe(SQLITE_REFUSALS.attach);
    expect(refusal('BEGIN', 'transaction')).toBe(SQLITE_REFUSALS.transaction);
  });

  it('a script may group its statements with BEGIN and COMMIT, but never ATTACH', () => {
    const split = splitSqlite("BEGIN; ATTACH 'x.db' AS x");
    if (!split.ok) throw new Error(split.diagnostic.message);
    const [begin, attach] = split.statements as [SqliteStatement, SqliteStatement];
    expect(sqliteStatementRefusal(begin, 'transaction', 'script')).toBeNull();
    expect(sqliteStatementRefusal(attach, 'attach', 'script')).toBe(SQLITE_REFUSALS.attach);
  });

  it('refuses load_extension, VACUUM INTO and a PRAGMA that changes how the file opens', () => {
    expect(refusal("SELECT load_extension('evil')")).toBe(SQLITE_REFUSALS.extension);
    expect(refusal("vacuum into '/tmp/copy.db'", 'write')).toBe(SQLITE_REFUSALS.vacuumInto);
    expect(refusal('PRAGMA journal_mode = wal', 'write')).toBe(SQLITE_REFUSALS.openPragma);
    expect(refusal('pragma main.locking_mode=exclusive', 'write')).toBe(SQLITE_REFUSALS.openPragma);
    expect(refusal("PRAGMA key('secret')", 'write')).toBe(SQLITE_REFUSALS.openPragma);
  });

  it('runs a read of those PRAGMAs, a plain VACUUM, other PRAGMAs and ordinary statements', () => {
    expect(refusal('PRAGMA journal_mode')).toBeNull();
    expect(refusal('VACUUM', 'write')).toBeNull();
    expect(refusal('PRAGMA user_version = 3', 'write')).toBeNull();
    expect(refusal('PRAGMA table_info(t)')).toBeNull();
    expect(refusal("SELECT 'load_extension(' AS text")).toBeNull();
    expect(refusal('INSERT INTO t VALUES (1)', 'write')).toBeNull();
  });
});
