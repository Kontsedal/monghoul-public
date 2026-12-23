import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  analyzePostgresqlSql,
  explainedMessage,
  MISSING_SEMICOLON_HINT,
  type PostgresqlSelected,
  selectPostgresqlStatement
} from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';

/** The analysis and the statement a run takes. Offsets are UTF-16 offsets into the text. */

const caret = (at: number) => ({ selectionStart: at, selectionEnd: at, cursorOffset: at });
const range = (start: number, end: number) => ({
  selectionStart: start,
  selectionEnd: end,
  cursorOffset: end
});

/** The text of the chosen statement, or the refusal's code. */
async function pick(text: string, offsets: ReturnType<typeof caret>): Promise<string> {
  const selected = await selectPostgresqlStatement(text, offsets);
  return selected.state === 'statement'
    ? text.slice(selected.statement.startUtf16, selected.statement.endUtf16)
    : selected.reasonCode;
}

function statementOf(selected: PostgresqlSelected) {
  if (selected.state !== 'statement') throw new Error(`refused: ${selected.reasonCode}`);
  return selected.statement;
}

describe('the caret', () => {
  const TEXT = 'SELECT 1; SELECT 2;  ';
  //            0         10        20

  it('takes the statement it is in, up to one place after its semicolon', async () => {
    expect(await pick(TEXT, caret(0))).toBe('SELECT 1');
    expect(await pick(TEXT, caret(4))).toBe('SELECT 1');
    // Before the `;` and just after it.
    expect(await pick(TEXT, caret(8))).toBe('SELECT 1');
    expect(await pick(TEXT, caret(9))).toBe('SELECT 1');
    expect(await pick(TEXT, caret(10))).toBe('SELECT 2');
    expect(await pick(TEXT, caret(19))).toBe('SELECT 2');
  });

  it('on whitespace takes the next statement, else the previous one', async () => {
    expect(await pick('SELECT 1;   SELECT 2', caret(10))).toBe('SELECT 2');
    expect(await pick(TEXT, caret(20))).toBe('SELECT 2');
    expect(await pick(TEXT, caret(21))).toBe('SELECT 2');
    expect(await pick('  SELECT 1', caret(0))).toBe('SELECT 1');
  });

  it('a statement that starts at a semicolon takes the caret there', async () => {
    expect(await pick('SELECT 1;SELECT 2', caret(9))).toBe('SELECT 2');
  });

  it('a leading comment and an empty statement take the next statement', async () => {
    const text = 'SELECT 1; /* about two */ SELECT 2';
    expect(await pick(text, caret(13))).toBe('SELECT 2');
    expect(await pick('SELECT 1;;; SELECT 2', caret(10))).toBe('SELECT 2');
  });

  it('the last statement runs to the end of the text', async () => {
    const text = 'SELECT 1; SELECT 2 -- tail';
    expect(await pick(text, caret(text.length))).toBe('SELECT 2 -- tail');
  });

  it('empty or comment-only text is EMPTY_QUERY (rule 4)', async () => {
    for (const text of ['', '   ', '-- only', '/* a */ ; ;']) {
      expect(await pick(text, caret(0))).toBe('EMPTY_QUERY');
    }
  });

  it('a syntax error anywhere stops a caret run, with its place (rule 6)', async () => {
    const selected = await selectPostgresqlStatement('SELECT 1; SELEC 2', caret(3));
    expect(selected).toEqual({
      state: 'refused',
      reasonCode: 'PARSE_ERROR',
      diagnostic: { message: 'syntax error at or near "SELEC"', startUtf16: 10, endUtf16: 17 }
    });
  });
});

describe('the selection (rules 1 and 5)', () => {
  it('is the whole candidate: one statement, its `;` and blanks allowed', async () => {
    const text = 'SELECT 1;\n  SELECT 2;\nSELECT 3';
    expect(await pick(text, range(10, 21))).toBe('SELECT 2');
    expect(await pick(text, range(21, 10))).toBe('SELECT 2');
  });

  it('a selection made backward is the same selection, not a caret', async () => {
    const text = 'SELECT 1; SELECT 2';
    // The caret sits at the selection's start: a caret run would take SELECT 1.
    expect(
      await pick(text, { selectionStart: text.length, selectionEnd: 0, cursorOffset: 0 })
    ).toBe('MULTIPLE_STATEMENTS');
  });

  it('two statements are MULTIPLE_STATEMENTS; blanks are EMPTY_QUERY', async () => {
    const text = 'SELECT 1; SELECT 2';
    expect(await pick(text, range(0, text.length))).toBe('MULTIPLE_STATEMENTS');
    expect(await pick('SELECT 1;   ', range(9, 12))).toBe('EMPTY_QUERY');
    expect(await pick('SELECT 1; -- c', range(9, 14))).toBe('EMPTY_QUERY');
  });

  it('runs with a syntax error elsewhere in the text', async () => {
    const text = 'SELEC broken; SELECT 2; also broken';
    expect(await pick(text, range(14, 22))).toBe('SELECT 2');
    expect(
      (await analyzePostgresqlSql({ text, requestRevision: 1, ...range(14, 22) })).statements
    ).toEqual([]);
  });

  it('never runs a guessed part of a broken selection: the error is at its buffer place', async () => {
    const text = 'SELECT 1; SELECT 😀 SELEC 2';
    const selected = await selectPostgresqlStatement(text, range(10, text.length));
    expect(selected.state).toBe('refused');
    if (selected.state !== 'refused') return;
    expect(selected.reasonCode).toBe('PARSE_ERROR');
    // The error is at "2", after the emoji's two code units.
    expect(text.slice(selected.diagnostic!.startUtf16)).toBe('2');
  });

  it('keeps the byte and UTF-16 ranges of the whole text after an emoji', async () => {
    const text = 'SELECT \'😀\';\r\nSELECT \'é\', "we""ird";';
    const start = text.indexOf('SELECT', 2);
    const statement = statementOf(await selectPostgresqlStatement(text, range(start, text.length)));
    expect(statement.text).toBe(`SELECT 'é', "we""ird"`);
    expect(text.slice(statement.startUtf16, statement.endUtf16)).toBe(statement.text);
    expect(
      Buffer.from(text, 'utf8').subarray(statement.byteStart, statement.byteEnd).toString('utf8')
    ).toBe(statement.text);
  });

  it('a half of a surrogate pair at the edge is refused, not cut', async () => {
    const text = "SELECT '😀'";
    const selected = await selectPostgresqlStatement(text, range(0, 9));
    expect(selected).toMatchObject({ state: 'refused', reasonCode: 'PARSE_ERROR' });
  });
});

describe('the analysis', () => {
  it('holds the hash, the revision, every statement with its class, and the selection', async () => {
    const text = 'SELECT 1; DELETE FROM t; CHECKPOINT';
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 7, ...caret(12) });
    expect(analysis).toEqual({
      sourceHash: createHash('sha256').update(text, 'utf8').digest('hex'),
      requestRevision: 7,
      statements: [
        {
          startUtf16: 0,
          endUtf16: 8,
          command: 'SELECT',
          statementClass: 'read',
          allowed: true,
          requiresDestructiveReview: false
        },
        {
          startUtf16: 10,
          endUtf16: 23,
          command: 'DELETE',
          statementClass: 'dml',
          allowed: true,
          requiresDestructiveReview: true
        },
        {
          startUtf16: 25,
          endUtf16: 35,
          command: 'CHECKPOINT',
          statementClass: 'unsupported',
          allowed: false,
          requiresDestructiveReview: false,
          reasonCode: 'maintenance'
        }
      ],
      diagnostics: [],
      selection: {
        state: 'statement',
        statement: {
          startUtf16: 10,
          endUtf16: 23,
          command: 'DELETE',
          statementClass: 'dml',
          allowed: true,
          requiresDestructiveReview: true
        }
      }
    });
  });

  it('the hash is of the UTF-8 bytes, so text that differs in one code unit differs', async () => {
    const a = await analyzePostgresqlSql({ text: "SELECT 'é'", requestRevision: 1, ...caret(0) });
    const b = await analyzePostgresqlSql({ text: "SELECT 'e'", requestRevision: 1, ...caret(0) });
    expect(a.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.sourceHash).not.toBe(b.sourceHash);
  });

  it('a parse error is one diagnostic to the end of its line', async () => {
    const text = 'SELECT 1;\nSELEC 2 FROM t;\nSELECT 3';
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.statements).toEqual([]);
    expect(analysis.diagnostics).toEqual([
      { message: 'syntax error at or near "SELEC"', startUtf16: 10, endUtf16: 25 }
    ]);
    expect(analysis.selection).toEqual({
      state: 'refused',
      reasonCode: 'PARSE_ERROR',
      diagnostic: analysis.diagnostics[0]
    });
  });

  it('a statement word at a line start after code with no semicolon says the semicolon may be missing', async () => {
    const text = 'SELECT * FROM "sales"."orders"\n\n\nSELECT * FROM "sales"."customers"';
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.diagnostics[0]?.message).toBe(
      `syntax error at or near "SELECT". ${MISSING_SEMICOLON_HINT}`
    );
    // With the semicolon there is no error; a word inside a line, or a typo, keeps the plain text.
    expect(explainedMessage('SELECT 1;\nSELECT 2', 'syntax error at or near "SELECT"', 10)).toBe(
      'syntax error at or near "SELECT"'
    );
    expect(explainedMessage('SELECT 1 SELECT 2', 'syntax error at or near "SELECT"', 9)).toBe(
      'syntax error at or near "SELECT"'
    );
    expect(explainedMessage('SELECT 1\nSELEC 2', 'syntax error at or near "SELEC"', 9)).toBe(
      'syntax error at or near "SELEC"'
    );
    // In a selection, only the code of the selection counts as before.
    expect(explainedMessage('SELECT 1\nSELECT 2', 'syntax error at or near "SELECT"', 9, 9)).toBe(
      'syntax error at or near "SELECT"'
    );
  });

  it('no hint when the text before the word is the start of the same statement', async () => {
    for (const text of [
      'CREATE VIEW v\nSELECT 1',
      'CREATE TABLE t2\nSELECT * FROM t',
      'INSERT INTO t\nSET a = 1'
    ]) {
      const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
      expect({ text, message: analysis.diagnostics[0]?.message }).toEqual({
        text,
        message: expect.not.stringContaining(MISSING_SEMICOLON_HINT)
      });
    }
  });

  it('an error at the end of the input marks its last character', async () => {
    const text = 'SELECT 1 +';
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.diagnostics).toEqual([
      { message: 'syntax error at end of input', startUtf16: 9, endUtf16: 10 }
    ]);
  });

  it('the hash of non-ASCII text is of its UTF-8 bytes', async () => {
    const text = "SELECT 'é😀'";
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.sourceHash).toBe(
      createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
    );
  });

  it('a mark never holds a line break or half of a surrogate pair', async () => {
    const mark = async (text: string) => {
      const [d] = (await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) }))
        .diagnostics;
      return text.slice(d!.startUtf16, d!.endUtf16);
    };
    expect(await mark('SELECT 1 +\n')).toBe('+');
    expect(await mark('SELECT 1 +\r\n')).toBe('+');
    expect(await mark('SELECT (😀')).toBe('😀');
    expect(await mark('SELEC 1\r\nSELECT 2')).toBe('SELEC 1');
  });

  it("a selection's mark stays inside the selection", async () => {
    const text = 'SELECT 1 + 2 FROM t';
    const selected = await selectPostgresqlStatement(text, range(0, 10));
    expect(selected.state).toBe('refused');
    if (selected.state !== 'refused') return;
    const { startUtf16, endUtf16 } = selected.diagnostic!;
    expect(endUtf16).toBeLessThanOrEqual(10);
    expect(text.slice(startUtf16, endUtf16)).toBe('+');
  });

  it('an error at the end of the text marks the character before it', async () => {
    const text = "SELECT 'open";
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    const [diagnostic] = analysis.diagnostics;
    expect(diagnostic!.endUtf16).toBeGreaterThan(diagnostic!.startUtf16);
    expect(diagnostic!.endUtf16).toBeLessThanOrEqual(text.length);
  });

  it('a NUL is a diagnostic at its place, and nothing after it runs', async () => {
    const text = 'SELECT 1\0; DROP TABLE t';
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.statements).toEqual([]);
    expect(analysis.diagnostics[0]).toMatchObject({
      message: 'The SQL text holds a NUL character.',
      startUtf16: 8
    });
    expect(analysis.selection.state).toBe('refused');
  });

  it('dollar quotes, strings and nested comments keep their semicolons', async () => {
    const text = [
      `SELECT "we""ird;col", ';' /* a /* ; */ ; */;`,
      'SELECT $tag$ ; $$ ; $tag$;',
      "SELECT E'\\';'"
    ].join('\r\n');
    const analysis = await analyzePostgresqlSql({ text, requestRevision: 1, ...caret(0) });
    expect(analysis.statements.map((s) => text.slice(s.startUtf16, s.endUtf16))).toEqual([
      `SELECT "we""ird;col", ';' /* a /* ; */ ; */`,
      'SELECT $tag$ ; $$ ; $tag$',
      "SELECT E'\\';'"
    ]);
  });
});
