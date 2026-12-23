/**
 * Redis key bytes as readable text: UTF-8 stays, other bytes are `\xNN`, controls and format
 * characters escape, and `\` doubles, so two different keys never look alike.
 */

/** The length of the UTF-8 sequence that `lead` starts, or 0 for a byte that starts none. */
function sequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

const hex = (byte: number) => `\\x${byte.toString(16).padStart(2, '0')}`;

/** A format character: invisible, or one that changes the order of the text around it. */
const FORMAT = /^\p{Cf}$/u;

/** One character's text: a control character, a format character and the backslash are escaped. */
function shown(char: string): string {
  if (char === '\\') return '\\\\';
  if (char === '\n') return '\\n';
  if (char === '\r') return '\\r';
  if (char === '\t') return '\\t';
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x20 || code === 0x7f) return hex(code);
  return FORMAT.test(char) ? `\\u{${code.toString(16)}}` : char;
}

// `ignoreBOM` keeps U+FEFF: the default drops it, and an empty result would show as `\x00`.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Tokens of whole characters or escapes, so a cut never splits one. */
export function redisBytesTokens(bytes: Uint8Array): string[] {
  const tokens: string[] = [];
  let at = 0;
  while (at < bytes.length) {
    const length = sequenceLength(bytes[at] ?? 0);
    if (length > 0 && at + length <= bytes.length) {
      try {
        // The strict decoder refuses an overlong form, a surrogate and a wrong continuation.
        const char = strict.decode(bytes.subarray(at, at + length));
        if (char.length > 0) {
          tokens.push(shown(char));
          at += length;
          continue;
        }
      } catch {
        // Not a character: the lead byte shows as hex, and the next byte starts again.
      }
    }
    tokens.push(hex(bytes[at] ?? 0));
    at++;
  }
  return tokens;
}

/** `bytes` as text: UTF-8 where it is valid, `\xNN` for every other byte. */
export function redisBytesText(bytes: Uint8Array): string {
  return redisBytesTokens(bytes).join('');
}

/** The escapes `shown` writes, read back. */
const ESCAPE = /\\(x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|[\\nrt])/y;

/** Typed display form back to bytes, so every listed key can be typed; errors give their words. */
export function redisTextBytes(text: string): Uint8Array | { error: string } {
  const bytes: number[] = [];
  const utf8 = new TextEncoder();
  let at = 0;
  while (at < text.length) {
    if (text[at] !== '\\') {
      const char = String.fromCodePoint(text.codePointAt(at) ?? 0);
      bytes.push(...utf8.encode(char));
      at += char.length;
      continue;
    }
    ESCAPE.lastIndex = at;
    const match = ESCAPE.exec(text);
    if (!match?.[1]) return { error: 'Write a byte as \\xNN, a backslash as \\\\.' };
    const code = match[1];
    if (code.startsWith('x')) bytes.push(Number.parseInt(code.slice(1), 16));
    else if (code.startsWith('u')) {
      const point = Number.parseInt(code.slice(2, -1), 16);
      if (point > 0x10ffff) return { error: 'The character after \\u is past U+10FFFF.' };
      // UTF-8 holds no surrogate: the encoder would write U+FFFD in its place.
      if (point >= 0xd800 && point <= 0xdfff) {
        return { error: 'The character after \\u is a surrogate, which UTF-8 cannot hold.' };
      }
      bytes.push(...utf8.encode(String.fromCodePoint(point)));
    } else bytes.push({ '\\': 0x5c, n: 0x0a, r: 0x0d, t: 0x09 }[code] ?? 0);
    at += match[0].length;
  }
  return Uint8Array.from(bytes);
}

const strictText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** UTF-8 text, else base64; null for an empty key. */
export function redisCopyText(base64: string): { text: string; base64: boolean } | null {
  if (base64 === '') return null;
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  try {
    return { text: strictText.decode(bytes), base64: false };
  } catch {
    return { text: base64, base64: true };
  }
}

/** One display token of a value: a character as it is, or an escape the view colours. */
export interface RedisValueToken {
  text: string;
  escape: boolean;
}

/**
 * Value tokens: line breaks, tabs and backslashes stay; other controls and non-UTF-8 bytes escape.
 */
export function redisValueTokens(bytes: Uint8Array): RedisValueToken[] {
  const tokens: RedisValueToken[] = [];
  let at = 0;
  while (at < bytes.length) {
    const byte = bytes[at] ?? 0;
    // A CR before a line break, a line break, a tab and a backslash are text.
    if (byte === 0x0d && bytes[at + 1] === 0x0a) {
      tokens.push({ text: '\n', escape: false });
      at += 2;
      continue;
    }
    if (byte === 0x0a || byte === 0x09 || byte === 0x5c) {
      tokens.push({ text: String.fromCharCode(byte), escape: false });
      at++;
      continue;
    }
    const length = sequenceLength(byte);
    if (length > 0 && at + length <= bytes.length) {
      try {
        const char = strict.decode(bytes.subarray(at, at + length));
        if (char.length > 0) {
          const text = shown(char);
          tokens.push({ text, escape: text !== char });
          at += length;
          continue;
        }
      } catch {
        // Not a character: the lead byte is an escape, and the next byte starts again.
      }
    }
    tokens.push({ text: hex(byte), escape: true });
    at++;
  }
  return tokens;
}

/** A byte that redis-cli reads as it is in a bare word: printable ASCII, no space, quote or `\`. */
const bareByte = (byte: number) =>
  byte > 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x27 && byte !== 0x5c;

/** One byte in double quotes: `\"`, `\\`, `\n`, `\r`, `\t`, printable ASCII, else `\xNN`. */
function quotedByte(byte: number): string {
  if (byte === 0x22) return '\\"';
  if (byte === 0x5c) return '\\\\';
  if (byte === 0x0a) return '\\n';
  if (byte === 0x0d) return '\\r';
  if (byte === 0x09) return '\\t';
  if (byte >= 0x20 && byte < 0x7f) return String.fromCharCode(byte);
  return hex(byte);
}

/** As redis-cli reads it: bare when plain ASCII, else double-quoted with escapes. */
export function redisCliQuote(bytes: Uint8Array): string {
  // A loop, not a spread: a long value passes the engine's argument limit.
  if (bytes.length > 0 && bytes.every(bareByte)) {
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return text;
  }
  let text = '"';
  for (const byte of bytes) text += quotedByte(byte);
  return `${text}"`;
}

/** A character over U+007F that the editor shows as it is: a letter, mark, number or symbol. */
const PLAIN = /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u;
/** Characters that draw nothing. */
const INVISIBLE = /^[\p{Default_Ignorable_Code_Point}\u2800]$/u;
/** A combining mark: it draws on the character before it. */
const MARK = /^\p{M}$/u;

/** A plain non-ASCII character at `at`; a mark only after a drawn character. */
function plainCharAt(
  bytes: Uint8Array,
  at: number,
  afterBase: boolean
): { text: string; length: number } | null {
  const length = sequenceLength(bytes[at] ?? 0);
  if (length < 2 || at + length > bytes.length) return null;
  try {
    const text = strict.decode(bytes.subarray(at, at + length));
    if (!PLAIN.test(text) || INVISIBLE.test(text)) return null;
    if (MARK.test(text) && !afterBase) return null;
    return { text, length };
  } catch {
    return null;
  }
}

/** As `redisCliQuote`, but readable UTF-8 stays text, for the read draft. */
export function redisCliQuoteText(bytes: Uint8Array): string {
  let text = '';
  let bare = bytes.length > 0;
  let at = 0;
  /** The last character went out as it is and is visible, so a mark may draw on it. */
  let afterBase = false;
  while (at < bytes.length) {
    const char = plainCharAt(bytes, at, afterBase);
    if (char) {
      text += char.text;
      at += char.length;
      afterBase = true;
      continue;
    }
    const byte = bytes[at] ?? 0;
    if (!bareByte(byte)) bare = false;
    text += quotedByte(byte);
    afterBase = bareByte(byte);
    at++;
  }
  return bare ? text : `"${text}"`;
}
