/**
 * A command engine's text as a log row and an assistant's trail keep it. A Redis command can hold a password
 * (AUTH, HELLO, MIGRATE AUTH, CONFIG SET of a password) or a value, so a stored copy passes the
 * engine's redaction. An engine with no redaction yet keeps the text's byte count only, never the
 * text. Redis's redaction, by position, is `redisRedaction.ts`.
 */
import type { CommandProviderId } from '@shared/providers/command/commandRequest';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { redactRedisText } from '../redis/run/redisRedaction';

/** Each command engine's redaction of a text. */
const REDACTIONS: Partial<Record<CommandProviderId, (text: string) => string>> = {
  redis: redactRedisText
};

const decoder = new TextDecoder();

/**
 * Redis's secrets: each argument as the server reads it, decoded, so `"\x70ass"` is hidden as
 * `pass` too, and the guess of `guessedSecrets` beside it, so nothing it caught
 * is lost. A line the tokenizer cannot read keeps the guess only.
 */
function redisSecrets(text: string): string[] {
  const out = new Set<string>();
  for (const line of tokenizeRedisText(text)) {
    if (!line.ok) continue;
    for (const arg of line.args) {
      const word = decoder.decode(arg);
      if (word.length >= 2) out.add(word);
    }
  }
  for (const word of guessedSecrets(text)) out.add(word);
  return [...out];
}

/** Each command engine's secrets of a text; an engine with none takes the guess. */
const SECRETS: Partial<Record<CommandProviderId, (text: string) => string[]>> = {
  redis: redisSecrets
};

/**
 * The secrets of each command in `text`, of two or more characters: the first too, because a
 * password pasted alone on a line is the "unknown command" Redis echoes. A server
 * can echo an argument in its error (Redis quotes the arguments of an unknown command, and an ACL
 * SETUSER rule), so the log hides these in a run's error message, as it hides a
 * ClickHouse request's string values. A common word such as `GET` is hidden only where it is
 * quoted.
 */
export function commandSecrets(providerId: CommandProviderId, text: string): string[] {
  const out = new Set<string>();
  for (const secret of (SECRETS[providerId] ?? guessedSecrets)(text)) {
    // A long argument is a value: a server echoes it cut, which `withoutEchoedArgs` stores cut,
    // and a held secret of 1 MiB makes each scrub take seconds.
    if (secret.length > SECRET_CHARS) continue;
    out.add(secret);
    // The server writes CR and LF as spaces in an error.
    if (/[\r\n]/.test(secret)) out.add(secret.replace(/[\r\n]/g, ' '));
  }
  return [...out];
}

/** The longest argument held as a secret. */
const SECRET_CHARS = 1024;

/** The tokens of each line, unquoted, of two or more characters: a guess that knows no escape. */
function guessedSecrets(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const tokens = tokensOf(line);
    for (const token of tokens) if (token.length >= 2) out.add(token);
  }
  return [...out];
}

/** The tokens of one line: words split on blanks, with a quoted part as one token. */
function tokensOf(line: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i] as string)) i++;
    if (i >= line.length) break;
    let token = '';
    while (i < line.length && !/\s/.test(line[i] as string)) {
      const quote = line[i];
      if (quote === '"' || quote === "'") {
        i++;
        while (i < line.length && line[i] !== quote) {
          if (quote === '"' && line[i] === '\\' && i + 1 < line.length) i++;
          token += line[i];
          i++;
        }
        i++;
      } else {
        token += line[i];
        i++;
      }
    }
    tokens.push(token);
  }
  return tokens;
}

/**
 * A command engine's error with the arguments Redis echoes cut off: Redis cuts a long argument
 * to its first bytes and still closes the quote, a form `hideSecrets` cannot match. Any other
 * text stays as it is.
 */
export function withoutEchoedArgs(message: string): string {
  const at = message.indexOf(ECHO);
  return at === -1 ? message : `${message.slice(0, at + ECHO.length)} (not kept)`;
}

/** Where Redis starts to echo an unknown command's arguments. */
const ECHO = ', with args beginning with:';

/** `text` as a stored copy keeps it: the engine's redaction, else its UTF-8 byte count. */
export function redactCommandText(providerId: CommandProviderId, text: string): string {
  const redact = REDACTIONS[providerId];
  return redact ? redact(text) : `<${Buffer.byteLength(text, 'utf8')} bytes>`;
}
