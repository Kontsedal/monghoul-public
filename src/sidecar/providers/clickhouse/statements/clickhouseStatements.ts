/**
 * The statements of ClickHouse source, the one a run takes, and the editor's analysis. The
 * tokenizer splits the text at real semicolons: a semicolon in a string, a quoted name, a comment
 * or a `$tag$` string does not split. The statement at the caret or the selection follows
 * PostgreSQL's rules, so Run takes what the editor shows. Nothing here connects.
 */

import {
  clickhouseExplainKindOf,
  UNKNOWN_CLICKHOUSE_EXPLAIN_TEXT
} from '@shared/providers/clickhouse/clickhouseExplain';
import {
  type SqlAnalysis,
  type SqlAnalyzedStatement,
  type SqlDiagnostic,
  type SqlSelectionRefusal,
  WRITE_NOT_AVAILABLE_TEXT
} from '@shared/providers/sql/sqlAnalysis';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { SqlSelectionError, StatementNotSupportedError } from '../../providerUnavailable';
import type { SqlPlanFacts, SqlRunPlan, SqlSourceOffsets } from '../../sql/run/sqlProviders';
import { sqlSourceHash, statementUnderCaret } from '../../sql/run/sqlSelection';
import { type ClickhouseClassification, classifyClickhouse } from './clickhouseClassify';
import {
  clickhouseBindOf,
  clickhouseParameterUses,
  PARAMETERS_WRITE_TEXT
} from './clickhouseParams';
import { type ClickhouseSqlToken, lexClickhouse } from './clickhouseTokens';

/** One statement: from its first token to its semicolon, with no semicolon and no white space at the end. */
interface ClickhouseStatement {
  startUtf16: number;
  endUtf16: number;
  tokens: ClickhouseSqlToken[];
}

/** The statement a run takes, with its class; its ranges are offsets into the whole text. */
export type ClickhouseSelected =
  | {
      state: 'statement';
      statement: ClickhouseStatement;
      classification: ClickhouseClassification;
    }
  | { state: 'refused'; reasonCode: SqlSelectionRefusal; diagnostic?: SqlDiagnostic };

/** ClickHouse's plan: the shared plan with its statement's class. */
export interface ClickhouseRunPlan extends SqlRunPlan {
  classification: ClickhouseClassification;
}

/** Why Explain does not run for a statement: ClickHouse plans a SELECT only. */
export const CLICKHOUSE_EXPLAIN_NOT_AVAILABLE_TEXT =
  'Explain runs for a SELECT statement that is not an EXPLAIN.';

type Split =
  { ok: true; statements: ClickhouseStatement[] } | { ok: false; diagnostic: SqlDiagnostic };

/**
 * A tokenizer error from its place to the end of its line. It starts at an opening quote
 * or comment mark, so the mark is never empty.
 */
function diagnosticOf(text: string, message: string, at: number, base: number): SqlDiagnostic {
  let end = at + 1;
  while (end < text.length && text[end] !== '\n' && text[end] !== '\r') end++;
  return { message, startUtf16: at + base, endUtf16: end + base };
}

/** The statements of `text`; `base` moves each offset, for a selection inside a larger text. */
function split(text: string, base = 0): Split {
  const lexed = lexClickhouse(text);
  if (!lexed.ok)
    return { ok: false, diagnostic: diagnosticOf(text, lexed.message, lexed.at, base) };
  const statements: ClickhouseStatement[] = [];
  let current: ClickhouseSqlToken[] = [];
  // A statement runs from its first token to its semicolon or the end of the text, less the
  // white space before it: a comment after its last token is its own, as in PostgreSQL's
  // ranges, so the caret in that comment takes it.
  const close = (limit: number) => {
    if (current.length > 0) {
      let end = limit;
      while (end > current[current.length - 1]!.end && /[ \t\n\v\f\r]/.test(text[end - 1]!)) end--;
      statements.push({
        startUtf16: current[0]!.start + base,
        endUtf16: end + base,
        tokens: current.map((token) => ({
          ...token,
          start: token.start + base,
          end: token.end + base
        }))
      });
    }
    current = [];
  };
  for (const token of lexed.tokens) {
    if (token.kind === 'semicolon') close(token.start);
    else current.push(token);
  }
  close(text.length);
  return { ok: true, statements };
}

function chosen(statement: ClickhouseStatement): ClickhouseSelected {
  return { state: 'statement', statement, classification: classifyClickhouse(statement.tokens) };
}

function select(text: string, whole: Split, offsets: SqlSourceOffsets): ClickhouseSelected {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  if (start !== end) {
    // The selection is the whole candidate, and an error elsewhere does not stop it.
    const part = split(text.slice(start, end), start);
    if (!part.ok)
      return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic: part.diagnostic };
    if (part.statements.length === 0) return { state: 'refused', reasonCode: 'EMPTY_QUERY' };
    if (part.statements.length > 1) return { state: 'refused', reasonCode: 'MULTIPLE_STATEMENTS' };
    return chosen(part.statements[0]!);
  }
  if (!whole.ok)
    return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic: whole.diagnostic };
  const statement = statementUnderCaret(text, whole.statements, offsets.cursorOffset);
  return statement ? chosen(statement) : { state: 'refused', reasonCode: 'EMPTY_QUERY' };
}

/**
 * The statements a script of `text` takes: every statement of the selection, else of
 * the whole text, each with its class. An unclosed string or comment, or no statement, refuses.
 */
export function selectClickhouseScript(
  text: string,
  offsets: SqlSourceOffsets
):
  | { state: 'script'; statements: Extract<ClickhouseSelected, { state: 'statement' }>[] }
  | { state: 'refused'; reasonCode: SqlSelectionRefusal; diagnostic?: SqlDiagnostic } {
  const start = Math.min(offsets.selectionStart, offsets.selectionEnd);
  const end = Math.max(offsets.selectionStart, offsets.selectionEnd);
  const part = start !== end ? split(text.slice(start, end), start) : split(text);
  if (!part.ok) return { state: 'refused', reasonCode: 'PARSE_ERROR', diagnostic: part.diagnostic };
  if (part.statements.length === 0) return { state: 'refused', reasonCode: 'EMPTY_QUERY' };
  return {
    state: 'script',
    statements: part.statements.map(
      (statement) => chosen(statement) as Extract<ClickhouseSelected, { state: 'statement' }>
    )
  };
}

/** The statement a run of `text` takes from these offsets, with its class. */
export function selectClickhouseStatement(
  text: string,
  offsets: SqlSourceOffsets
): ClickhouseSelected {
  return select(text, split(text), offsets);
}

/**
 * The statement as the editor shows it. Where writes do not run, an allowed write is marked with
 * the refusal its Run gives.
 */
function analyzed(
  statement: ClickhouseStatement,
  classification: ClickhouseClassification,
  writes: boolean
): SqlAnalyzedStatement {
  const { startUtf16, endUtf16 } = statement;
  // The review reasons and the in-parts fact are the plan's; the analysis has no field for them.
  const { reviewReasons: _reasons, inParts: _inParts, ...shown } = classification;
  if (shown.allowed && shown.statementClass !== 'read' && !writes) {
    return {
      startUtf16,
      endUtf16,
      ...shown,
      allowed: false,
      reasonCode: 'write-not-available',
      reason: WRITE_NOT_AVAILABLE_TEXT
    };
  }
  return { startUtf16, endUtf16, ...shown };
}

/** The analysis the editor shows. */
export function analyzeClickhouseSql(
  input: SqlSourceOffsets & { text: string; requestRevision: number },
  writes = false
): SqlAnalysis {
  const whole = split(input.text);
  const picked = select(input.text, whole, input);
  return {
    sourceHash: sqlSourceHash(input.text),
    requestRevision: input.requestRevision,
    statements: whole.ok
      ? whole.statements.map((statement) =>
          analyzed(statement, classifyClickhouse(statement.tokens), writes)
        )
      : [],
    diagnostics: whole.ok ? [] : [whole.diagnostic],
    selection:
      picked.state === 'statement'
        ? {
            state: 'statement',
            statement: analyzed(picked.statement, picked.classification, writes)
          }
        : picked
  };
}

function refused(reason: string, message: string): never {
  throw new StatementNotSupportedError(reason, message);
}

/**
 * The plan of a run from `source` at `offsets`. Throws `SqlSelectionError` (no statement, two
 * statements, an unclosed string or comment) or `StatementNotSupportedError` (a refused
 * statement, a parameter, a write where `writes` is false, Explain of a statement that is not a
 * SELECT). Nothing is sent before it passes.
 */
export function planClickhouseRun(
  source: string,
  offsets: SqlSourceOffsets,
  options: {
    explain: boolean;
    /** The Explain kind the window wants; absent: a Plan. */
    request?: SqlExplainRequest;
    parameters: SqlRequest['parameters'];
    writes?: boolean;
  }
): ClickhouseRunPlan {
  const picked = selectClickhouseStatement(source, offsets);
  if (picked.state === 'refused') {
    const message = picked.diagnostic?.message ?? `No statement runs: ${picked.reasonCode}`;
    throw new SqlSelectionError(picked.reasonCode, message);
  }
  return planClickhouseStatement(source, picked, options);
}

/**
 * The checks of a single run on a statement already picked, by a Run or a script:
 * the class, writes, the values, Explain. Throws `StatementNotSupportedError` as a Run does.
 */
export function planClickhouseStatement(
  source: string,
  picked: Extract<ClickhouseSelected, { state: 'statement' }>,
  options: {
    explain: boolean;
    /** The Explain kind the window wants; absent: a Plan. */
    request?: SqlExplainRequest;
    parameters: SqlRequest['parameters'];
    writes?: boolean;
  }
): ClickhouseRunPlan {
  const { statement, classification } = picked;
  if (!classification.allowed) {
    refused(classification.reasonCode ?? 'unlisted-statement', classification.reason ?? '');
  }
  if (classification.statementClass !== 'read' && !options.writes) {
    refused('write-not-available', WRITE_NOT_AVAILABLE_TEXT);
  }
  const text = source.slice(statement.startUtf16, statement.endUtf16);
  const place = { sourceStartUtf16: statement.startUtf16, sourceEndUtf16: statement.endUtf16 };
  // The values the statement's `{name:Type}` take. A write takes none, because no test shows that
  // the server accepts them in every write form. The write is refused before its values are
  // checked, so no value is asked for.
  if (classification.statementClass !== 'read' && clickhouseParameterUses(text).length > 0) {
    refused('parameters-write', PARAMETERS_WRITE_TEXT);
  }
  const bind = clickhouseBindOf(text, options.parameters);
  if (options.explain) {
    // `EXPLAIN PLAN` plans a SELECT; an EXPLAIN of an EXPLAIN, SHOW or DESCRIBE has no plan.
    if (classification.command !== 'SELECT') {
      refused('explain-not-available', CLICKHOUSE_EXPLAIN_NOT_AVAILABLE_TEXT);
    }
    // The prefix is the kind's own text, never the window's.
    const kind = clickhouseExplainKindOf(options.request);
    if (kind === null) refused('explain-option', UNKNOWN_CLICKHOUSE_EXPLAIN_TEXT);
    return {
      text: `${kind.prefix}${text}`,
      ...place,
      prefixUtf16: kind.prefix.length,
      explain: kind.request,
      facts: { statementClass: 'read', command: 'EXPLAIN', destructive: false },
      classification,
      bind
    };
  }
  const facts: SqlPlanFacts = {
    // An allowed statement is a read, a dml or a ddl; `unsupported` refused above.
    statementClass:
      classification.statementClass === 'unsupported' ? 'read' : classification.statementClass,
    command: classification.command,
    destructive: classification.requiresDestructiveReview
  };
  return { text, ...place, prefixUtf16: 0, facts, classification, bind };
}
