/**
 * The statements of a console text: one rule
 * for the editor, which marks them, and the route, which picks the one a Run takes. A statement is
 * one command line, or a MULTI line through its EXEC line; a MULTI with no EXEC runs to the end of
 * the text. A line the tokenizer refuses is a statement of its own, or makes its block's mark an
 * error. The marks are advice: the run plans the text again, and the server decides.
 */
import { statementUnderCaret } from '../sql/statementPick';
import { classifyRedisCommand } from './redisClassify';
import { REDIS_REFUSAL_WORDS, redisCommandName } from './redisCommandTable';
import { type RedisTokenError, tokenizeRedisText } from './redisTokens';

export interface RedisStatement {
  /** The statement's half-open range in the text, in UTF-16 units. */
  startUtf16: number;
  endUtf16: number;
  /** The line of its first command, from 0. */
  line: number;
  /** The table's name of its first command, such as `HGETALL`; null when there is none. */
  command: string | null;
  /** The tokenizer's first error in it. */
  error?: RedisTokenError;
  /** The table's words for its first refused command. */
  refusal?: string;
  /** Where the line of that refused command starts, for the editor's mark. */
  refusalAt?: number;
  write: boolean;
}

const isWord = (args: readonly Uint8Array[], word: string) =>
  args[0] !== undefined && redisCommandName(args[0]) === word;

/** The statements of `text`, in order. */
export function redisStatements(text: string): RedisStatement[] {
  const lines = tokenizeRedisText(text);
  const statements: RedisStatement[] = [];
  for (let at = 0; at < lines.length; at++) {
    const first = lines[at];
    if (!first) break;
    let last = at;
    if (first.ok && isWord(first.args, 'MULTI')) {
      // The block runs to its EXEC line, or to the end of the text.
      while (last + 1 < lines.length) {
        last++;
        const line = lines[last];
        if (line?.ok && isWord(line.args, 'EXEC')) break;
      }
    }
    const block = lines.slice(at, last + 1);
    const statement: RedisStatement = {
      startUtf16: first.start,
      endUtf16: (lines[last] ?? first).end,
      line: first.line,
      command: null,
      write: false
    };
    const inBlock = first.ok && isWord(first.args, 'MULTI');
    if (inBlock) {
      statement.command = 'MULTI';
      // A block with no EXEC line is refused by the run plan's rule for its shape.
      const end = block[block.length - 1];
      if (block.length < 2 || !end?.ok || !isWord(end.args, 'EXEC')) {
        statement.refusal = REDIS_REFUSAL_WORDS['multi-shape'];
        statement.refusalAt = first.start;
      }
    }
    for (const line of block) {
      if (!line.ok) {
        statement.error ??= line.error;
        continue;
      }
      // The block's own MULTI and EXEC lines are its shape, which the run plan checks above.
      if (inBlock && (isWord(line.args, 'MULTI') || isWord(line.args, 'EXEC'))) continue;
      const classified = classifyRedisCommand(line.args);
      if (!classified.ok) {
        if (statement.refusal === undefined) {
          statement.refusal = classified.text;
          statement.refusalAt = line.start;
        }
        statement.command ??= line.args[0] ? redisCommandName(line.args[0]) : null;
        continue;
      }
      statement.command ??= classified.name;
      if (classified.commandClass === 'write') statement.write = true;
    }
    statements.push(statement);
    at = last;
  }
  return statements;
}

/**
 * The text a Run takes: the selection's slice, else with no selection the statement under the
 * caret (the one that holds it, else the next, else the last). Null when there is
 * no command: a selection of only blanks runs nothing, as on a SQL draft, and never the command
 * at the caret, which may be in another range of a multi-cursor.
 */
export function pickRedisStatement(
  text: string,
  selection: { start: number; end: number; caret: number }
): { text: string; startUtf16: number; endUtf16: number } | null {
  if (selection.end > selection.start) {
    const slice = text.slice(selection.start, selection.end);
    return tokenizeRedisText(slice).length > 0
      ? { text: slice, startUtf16: selection.start, endUtf16: selection.end }
      : null;
  }
  // Redis has no `;`: the pick reads no character of the text.
  const picked = statementUnderCaret([], redisStatements(text), selection.caret);
  if (!picked) return null;
  return {
    text: text.slice(picked.startUtf16, picked.endUtf16),
    startUtf16: picked.startUtf16,
    endUtf16: picked.endUtf16
  };
}
