/**
 * The layout of stored code for reading (a log's request, an assistant's recorded query), laid out
 * by the editor's own Format: Prettier (`formatCode`) for MongoDB, `formatSql` in the engine's
 * dialect for SQL. SQL changes white space only; MongoDB code also takes the editor's quotes and
 * semicolons. Code that does not format shows as stored. The stored text never changes; Copy Query
 * and Open as Draft take it. The formatters load on demand; `formattedNow` answers from kept
 * results, so a text seen before renders formatted at once.
 */
import { type FormatDialect, formatSql } from '@shared/providers/sql/formatSql';
import { formatCode } from './formatCode';

/** What formats a text: MongoDB's JavaScript, or a SQL dialect. */
export type DisplayFormat = 'javascript' | FormatDialect;

/** A longer text shows as stored: Prettier's time grows with the text. */
export const DISPLAY_FORMAT_MAX = 100_000;

/** How many results are kept; the oldest goes first. */
const KEPT_MAX = 200;
const kept = new Map<string, string>();
const running = new Map<string, Promise<string>>();

const keyOf = (code: string, format: DisplayFormat, width: number | undefined) =>
  `${format}:${width ?? ''}\n${code}`;

/**
 * The language and the format of a stored request by its engine. A SQL engine's reads as SQL and
 * formats in its dialect; a command engine's (Redis) is plain text, with no format, so a quoted
 * key is not colored as JavaScript; every other request is MongoDB's JavaScript.
 */
export function codeLookOf(providerId: string | null | undefined): {
  language: 'javascript' | 'sql' | 'plaintext';
  format: DisplayFormat | undefined;
} {
  if (providerId === 'postgresql' || providerId === 'clickhouse' || providerId === 'sqlite') {
    return { language: 'sql', format: providerId };
  }
  if (providerId === 'redis') return { language: 'plaintext', format: undefined };
  return { language: 'javascript', format: 'javascript' };
}

/** The formatted text when it is known already, else undefined. */
export function formattedNow(
  code: string,
  format: DisplayFormat,
  width?: number
): string | undefined {
  return kept.get(keyOf(code, format, width));
}

/**
 * `code` laid out for reading, or `code` itself when it does not format. It never throws.
 * `width` is the line width in characters for MongoDB code in a narrow pane; the editor's width
 * when it is not given. SQL takes no width: `formatSql` puts each clause on its own line.
 */
export function formatForDisplay(
  code: string,
  format: DisplayFormat,
  width?: number
): Promise<string> {
  const key = keyOf(code, format, width);
  const known = kept.get(key);
  if (known !== undefined) return Promise.resolve(known);
  const started = running.get(key);
  if (started) return started;
  const run = (async () => {
    let text = code;
    if (code.length <= DISPLAY_FORMAT_MAX && code.trim() !== '') {
      try {
        text =
          format === 'javascript' ? await formatCode(code, width) : await formatSql(code, format);
      } catch {
        text = code;
      }
    }
    if (kept.size >= KEPT_MAX) {
      const oldest = kept.keys().next().value;
      if (oldest !== undefined) kept.delete(oldest);
    }
    kept.set(key, text);
    running.delete(key);
    return text;
  })();
  running.set(key, run);
  return run;
}

/** Forgets every result, for a test. */
export function clearDisplayFormats(): void {
  kept.clear();
  running.clear();
}
