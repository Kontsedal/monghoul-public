/**
 * What every SQL engine's analysis shares: the hash of the source and the
 * statement under the caret.
 * PostgreSQL's parser and ClickHouse's tokenizer give the statements; these pick one the same way.
 */
import { createHash } from 'node:crypto';

/** SHA-256 of the exact UTF-8 text. */
export function sqlSourceHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// The pick lives in `shared`: the editor marks the statement Run takes by
// the same rule. The server stays the authority: a run parses the text again.
export { statementUnderCaret } from '@shared/providers/sql/statementPick';
