/**
 * ClickHouse's reading of a table export's filter. The sidecar
 * has no ClickHouse parser, so the app's lexer reads the filter as the server does: its brackets
 * must close inside it, with no semicolon and no string or comment left open.
 */
import { FILTER_SHAPE_TEXT } from '@shared/providers/sql/sqlTableStatements';
import { lexClickhouse } from './clickhouseTokens';

export function clickhouseFilterProblem(filter: string): string | null {
  const lexed = lexClickhouse(filter);
  if (!lexed.ok) return FILTER_SHAPE_TEXT;
  let depth = 0;
  for (const token of lexed.tokens) {
    if (token.kind === 'semicolon') return FILTER_SHAPE_TEXT;
    if (token.kind === 'open') depth++;
    if (token.kind === 'close' && --depth < 0) return FILTER_SHAPE_TEXT;
  }
  return depth === 0 ? null : FILTER_SHAPE_TEXT;
}
