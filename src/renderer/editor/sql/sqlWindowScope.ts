/**
 * The part of a window's brackets the caret is in, for completion: `OVER (...)` and
 * `WINDOW w AS (...)` have clauses of their own, so the select list's words
 * do not fit there. `analyzeScope` reads PARTITION BY as GROUP BY and ORDER BY as ORDER BY, and
 * `windowKeywordsAt` gives the window's words. Pure.
 */
import { keywordOf, type SqlToken } from '@shared/providers/sql/sqlTokens';

/** Before PARTITION BY or ORDER BY, after one of them, or in the frame (ROWS, RANGE, GROUPS). */
export type SqlWindowPart = 'start' | 'partition' | 'order' | 'frame';

const isName = (token: SqlToken | undefined) =>
  token !== undefined && !token.open && (token.kind === 'word' || token.kind === 'quoted');

/**
 * The part of the window whose bracket opens at `open` in the code tokens, or null for a bracket
 * of no window: one after OVER, or after `WINDOW name AS`.
 */
export function windowPartAt(
  code: readonly SqlToken[],
  open: number,
  offset: number
): SqlWindowPart | null {
  const before = keywordOf(code[open - 1]);
  const named = before === 'AS' && isName(code[open - 2]) && keywordOf(code[open - 3]) === 'WINDOW';
  if (before !== 'OVER' && !named) return null;
  let part: SqlWindowPart = 'start';
  let depth = 0;
  for (let i = open + 1; i < code.length; i++) {
    const token = code[i] as SqlToken;
    if (token.start >= offset) break;
    if (token.kind === 'open') depth++;
    else if (token.kind === 'close') depth--;
    if (depth !== 0) continue;
    const word = keywordOf(token);
    if (word === 'PARTITION') part = 'partition';
    else if (word === 'ORDER') part = 'order';
    else if (word === 'ROWS' || word === 'RANGE' || word === 'GROUPS') part = 'frame';
  }
  return part;
}
