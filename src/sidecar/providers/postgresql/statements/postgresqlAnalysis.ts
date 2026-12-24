/**
 * The analysis of PostgreSQL source and the statement a run takes. The editor shows the analysis,
 * and the execute route takes its statement from the same selection, so Run takes what the editor
 * shows. Nothing here connects to a database or reads a secret.
 */
import { PARSER_LOADED_MESSAGE } from '@shared/providers/postgresql/postgresqlAnalysis';
import type {
  SqlAnalysis,
  SqlAnalyzedStatement,
  SqlDiagnostic,
  SqlSelectionRefusal
} from '@shared/providers/sql/sqlAnalysis';
import { logger } from '../../../platform/logger';
import { sqlSourceHash, statementUnderCaret } from '../../sql/run/sqlSelection';
import { classifyStatement, type PostgresqlClassification } from './postgresqlClassify';
import {
  embeddedParserLoad,
  type PostgresStatement,
  parsePostgresStatements as parseStatements
} from './postgresqlParser';

/** The editor's selection and caret, as UTF-16 offsets into the text. */
export interface PostgresqlSourceOffsets {
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
}

/** The statement a run takes, with its class; its ranges are offsets into the whole text. */
export type PostgresqlSelected =
  | { state: 'statement'; statement: PostgresStatement; classification: PostgresqlClassification }
  | {
      state: 'refused';
      reasonCode: SqlSelectionRefusal;
      diagnostic?: SqlDiagnostic;
    };

type ParseOutcome = Awaited<ReturnType<typeof parseStatements>>;

let reported = false;

/**
 * The parser's statements. The first call logs whether the parser started from the embedded bytes, so
 * the packaged smoke can fail a binary that loaded it from the build machine.
 * The PostgreSQL harness imports the parser module and not this one, so its output stays JSON lines.
 */
async function parsePostgresStatements(sql: string): Promise<ParseOutcome> {
  const outcome = await parseStatements(sql);
  if (!reported) {
    reported = true;
    logger.info(
      { fromBytes: embeddedParserLoad.fromBytes, wasmBytes: embeddedParserLoad.wasmBytes },
      PARSER_LOADED_MESSAGE
    );
  }
  return outcome;
}

const isLineBreak = (text: string, at: number) => text[at] === '\n' || text[at] === '\r';

/** The words that start a statement: a syntax error at one of them often means a missing `;`. */
const STATEMENT_WORDS = new Set([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'WITH',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'VALUES',
  'TABLE',
  'MERGE',
  'GRANT',
  'REVOKE',
  'EXPLAIN',
  'SHOW',
  'SET',
  'BEGIN',
  'COMMIT',
  'ROLLBACK'
]);

/** The hint of a syntax error at a statement word that starts its line. */
export const MISSING_SEMICOLON_HINT =
  'The statement before it may need a semicolon (;) at its end.';

/**
 * The parser's message, with a hint when it names a statement word that starts its line and
 * code before it has no `;`: two statements with no semicolon between them parse as one, and
 * PostgreSQL's text names only the second's first word.
 */
export function explainedMessage(
  text: string,
  message: string,
  at: number | null,
  from = 0
): string {
  if (at === null) return message;
  const word = /^syntax error at or near "([A-Za-z]+)"$/.exec(message)?.[1]?.toUpperCase();
  if (word === undefined || !STATEMENT_WORDS.has(word)) return message;
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  if (text.slice(Math.max(from, lineStart), at).trim() !== '') return message;
  const before = text.slice(from, at).trimEnd();
  if (before === '' || before.endsWith(';')) return message;
  return `${message}. ${MISSING_SEMICOLON_HINT}`;
}

/**
 * `explainedMessage`, kept only when the text before the error word parses alone as whole
 * statements: `CREATE VIEW v` on one line and `SELECT 1` on the next is one statement with a
 * missing AS, not two.
 */
async function hintedMessage(
  text: string,
  message: string,
  at: number | null,
  from = 0
): Promise<string> {
  const hinted = explainedMessage(text, message, at, from);
  if (hinted === message || at === null) return message;
  const before = await parsePostgresStatements(text.slice(from, at));
  return before.ok && before.statements.length > 0 ? hinted : message;
}

/**
 * A parse error from its position to the end of its line, or the whole range when the parser
 * gives no position. The mark holds no line break and never half of a surrogate pair. An
 * error at the end of a line or of the input marks the last character before it. A selection's
 * error stays inside the selection, `from` to `to`.
 */
function diagnosticOf(
  text: string,
  message: string,
  at: number | null,
  from = 0,
  to = text.length
): SqlDiagnostic {
  if (at === null) return { message, startUtf16: from, endUtf16: to };
  let end = at;
  while (end < to && !isLineBreak(text, end)) end++;
  if (end > at) return { message, startUtf16: at, endUtf16: end };
  let start = at;
  while (start > from && isLineBreak(text, start - 1)) start--;
  if (start === from) return { message, startUtf16: from, endUtf16: from };
  // Step back one character: a low surrogate after a high one is the second half of it.
  start--;
  const low = text.charCodeAt(start);
  if (low >= 0xdc00 && low <= 0xdfff && start > from) {
    const high = text.charCodeAt(start - 1);
    if (high >= 0xd800 && high <= 0xdbff) start--;
  }
  const width = (text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1;
  return { message, startUtf16: start, endUtf16: start + width };
}

/** A statement of the text after `prefix`, in the whole text's offsets. */
function moved(statement: PostgresStatement, prefix: string): PostgresStatement {
  const bytes = Buffer.byteLength(prefix, 'utf8');
  return {
    ...statement,
    byteStart: statement.byteStart + bytes,
    byteEnd: statement.byteEnd + bytes,
    startUtf16: statement.startUtf16 + prefix.length,
    endUtf16: statement.endUtf16 + prefix.length
  };
}

function chosen(statement: PostgresStatement): PostgresqlSelected {
  return { state: 'statement', statement, classification: classifyStatement(statement) };
}

async function select(
  text: string,
  whole: ParseOutcome,
  offsets: PostgresqlSourceOffsets
): Promise<PostgresqlSelected> {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  if (start !== end) {
    // The selection is the whole candidate, and an error elsewhere does not stop it: it parses
    // alone.
    const part = await parsePostgresStatements(text.slice(start, end));
    if (!part.ok) {
      const at = part.positionUtf16 === null ? null : part.positionUtf16 + start;
      const message = await hintedMessage(text, part.message, at, start);
      const diagnostic = diagnosticOf(text, message, at, start, end);
      return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic };
    }
    if (part.statements.length === 0) return { state: 'refused', reasonCode: 'EMPTY_QUERY' };
    if (part.statements.length > 1) return { state: 'refused', reasonCode: 'MULTIPLE_STATEMENTS' };
    return chosen(moved(part.statements[0]!, text.slice(0, start)));
  }
  if (!whole.ok) {
    return {
      state: 'refused',
      reasonCode: 'PARSE_ERROR',
      diagnostic: diagnosticOf(
        text,
        await hintedMessage(text, whole.message, whole.positionUtf16),
        whole.positionUtf16
      )
    };
  }
  const statement = statementUnderCaret(text, whole.statements, offsets.cursorOffset);
  return statement ? chosen(statement) : { state: 'refused', reasonCode: 'EMPTY_QUERY' };
}

/**
 * Every statement a script of `text` runs: those of the selection, else of the whole
 * text, in order, each with its AST and class and its offsets into the whole text. A parse error
 * or no statement refuses the script.
 */
export async function selectPostgresqlScript(
  text: string,
  offsets: PostgresqlSourceOffsets
): Promise<
  | { state: 'script'; statements: Extract<PostgresqlSelected, { state: 'statement' }>[] }
  | Extract<PostgresqlSelected, { state: 'refused' }>
> {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  const from = start === end ? 0 : start;
  const to = start === end ? text.length : end;
  const part = await parsePostgresStatements(text.slice(from, to));
  if (!part.ok) {
    const at = part.positionUtf16 === null ? null : part.positionUtf16 + from;
    const message = await hintedMessage(text, part.message, at, from);
    return {
      state: 'refused',
      reasonCode: 'PARSE_ERROR',
      diagnostic: diagnosticOf(text, message, at, from, to)
    };
  }
  if (part.statements.length === 0) return { state: 'refused', reasonCode: 'EMPTY_QUERY' };
  const prefix = text.slice(0, from);
  return {
    state: 'script',
    statements: part.statements.map(
      (statement) =>
        chosen(moved(statement, prefix)) as Extract<PostgresqlSelected, { state: 'statement' }>
    )
  };
}

/** The statement a run of `text` takes from these offsets, with its AST and class. */
export async function selectPostgresqlStatement(
  text: string,
  offsets: PostgresqlSourceOffsets
): Promise<PostgresqlSelected> {
  return select(text, await parsePostgresStatements(text), offsets);
}

function analyzed(
  statement: PostgresStatement,
  classification: PostgresqlClassification
): SqlAnalyzedStatement {
  return {
    startUtf16: statement.startUtf16,
    endUtf16: statement.endUtf16,
    ...classification
  };
}

/** The analysis the editor shows. */
export async function analyzePostgresqlSql(
  input: PostgresqlSourceOffsets & { text: string; requestRevision: number }
): Promise<SqlAnalysis> {
  const whole = await parsePostgresStatements(input.text);
  const picked = await select(input.text, whole, input);
  return {
    sourceHash: sqlSourceHash(input.text),
    requestRevision: input.requestRevision,
    statements: whole.ok
      ? whole.statements.map((statement) => analyzed(statement, classifyStatement(statement)))
      : [],
    diagnostics: whole.ok
      ? []
      : [
          diagnosticOf(
            input.text,
            await hintedMessage(input.text, whole.message, whole.positionUtf16),
            whole.positionUtf16
          )
        ],
    selection:
      picked.state === 'statement'
        ? { state: 'statement', statement: analyzed(picked.statement, picked.classification) }
        : picked
  };
}
