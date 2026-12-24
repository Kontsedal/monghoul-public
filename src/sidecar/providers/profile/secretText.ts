/**
 * The secrets of a profile kept out of a server's message. A server can echo a password or a value in an error: ClickHouse quotes a table function's
 * arguments, and Redis can echo a refused AUTH. Every engine's error passes `hideSecrets` with the
 * profile's secrets before it is shown, logged or stored.
 */
import { REDACTED } from '@shared/query/queryRedaction';

const REDACTED_STRING = `'${REDACTED}'`;

/**
 * Words that drivers write in their own messages. A secret equal to one of them is hidden only
 * where a message echoes it as a value: hidden in the prose, it blanks the message and tells the
 * reader the secret: `password` in "password authentication failed".
 */
const MESSAGE_WORDS = new Set([
  'admin',
  'authentication',
  'clickhouse',
  'connection',
  'database',
  'default',
  'mongodb',
  'password',
  'postgres',
  'postgresql',
  'redis',
  'sqlite',
  'username'
]);

/** A value that is no common word: long, or with a character a word has not. */
const unusual = (value: string) =>
  !MESSAGE_WORDS.has(value.toLowerCase()) && (value.length >= 8 || /[^A-Za-z0-9_]/.test(value));

/**
 * `message` with each secret value replaced by `[redacted]`, the longest first: where the echo
 * quotes it (`'value'`), where the echo stops inside it (`'val...` or `'val` at the end; the server
 * cuts a long echo), and anywhere for a value that is no common word. A value such as `user` or
 * `default` stays in the prose, so the error stays readable.
 */
export function hideSecrets(message: string, secrets: readonly string[]): string {
  let out = message;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    out = out.split(`'${secret}'`).join(REDACTED_STRING);
    if (unusual(secret)) out = out.split(secret).join(REDACTED);
    // A cut after the value's quote, or after a URL's `://` (its user information).
    for (const lead of ["'", '://']) {
      for (let length = secret.length - 1; length >= 1; length--) {
        const cut = `${lead}${secret.slice(0, length)}`;
        out = out.split(`${cut}...`).join(`${lead}${REDACTED}...`);
        if (out.endsWith(cut)) out = `${out.slice(0, -cut.length)}${lead}${REDACTED}`;
      }
    }
  }
  return out;
}
