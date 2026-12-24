/**
 * The console editor's marks. Pure: the controller runs it 150 ms after the last change. It
 * reads the shared statements, so the marks and the route's pick are one rule.
 *
 * - **Statements.** One per command line and one per MULTI block, each with its Run button; a
 *   refused one has none.
 * - **Markers.** A token error at its offset with its line, and a refused command over its first
 *   word with the table's words, which name no argument. The server's own check runs at
 *   Run only: the server decides.
 */
import type { SqlMarker, SqlStatementMark } from '@renderer/platform/services/platform';
import { redisStatements } from '@shared/providers/redis/redisStatements';

export interface ConsoleAnalysis {
  statements: SqlStatementMark[];
  markers: SqlMarker[];
}

const BLANK = /[ \t\r\v\f]/;

/** The span of the first word at or after `start`. */
function firstWord(text: string, start: number, end: number): { start: number; end: number } {
  let at = start;
  while (at < end && BLANK.test(text[at] as string)) at++;
  let stop = at;
  while (stop < end && !BLANK.test(text[stop] as string) && text[stop] !== '\n') stop++;
  return { start: at, end: Math.max(stop, at + 1) };
}

export function analyzeConsole(text: string): ConsoleAnalysis {
  const statements: SqlStatementMark[] = [];
  const markers: SqlMarker[] = [];
  for (const statement of redisStatements(text)) {
    const allowed = statement.error === undefined && statement.refusal === undefined;
    statements.push({
      startUtf16: statement.startUtf16,
      endUtf16: statement.endUtf16,
      allowed,
      semicolon: false,
      ...(statement.write ? { write: true } : {})
    });
    if (statement.error) {
      const line = text.slice(0, statement.error.at).split('\n').length;
      markers.push({
        startUtf16: statement.error.at,
        endUtf16: Math.min(statement.error.at + 1, statement.endUtf16),
        message: `Line ${line}: ${statement.error.message}`,
        severity: 'error'
      });
    } else if (statement.refusal) {
      // The refused command's own line: in a block it is not the block's first line.
      const word = firstWord(text, statement.refusalAt ?? statement.startUtf16, statement.endUtf16);
      markers.push({
        startUtf16: word.start,
        endUtf16: word.end,
        message: statement.refusal,
        severity: 'error'
      });
    }
  }
  return { statements, markers };
}
