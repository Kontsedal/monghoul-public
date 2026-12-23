/**
 * A Redis key as the MCP tools pass it. A key is `{ key }` when its bytes are UTF-8 text with no control character and no format character,
 * else `{ keyBase64 }`, the canonical base64 of its bytes. Both name the same bytes, so an
 * assistant passes a listed key back as it is, and two keys of different bytes never give the
 * same entry. A key over 2 KiB is listed with its size and its first 256 bytes only, under
 * `keyPrefix` or `keyPrefixBase64`, names the read tool does not take, so a prefix is never read
 * as another key; the read tool refuses a key over 2 KiB.
 */

/** The longest key the tools read whole, in bytes. */
const KEY_READ_BYTES = 2048;

/** The bytes a key over `KEY_READ_BYTES` is listed with. */
const KEY_PREFIX_BYTES = 256;

/**
 * The bytes a key of `size` bytes counts against the scan's key-byte bound: its own, or the
 * prefix a key over 2 KiB is listed with.
 */
export const listedKeyBytes = (size: number): number =>
  size > KEY_READ_BYTES ? KEY_PREFIX_BYTES : size;

/** A key's form in an answer and in an input. */
export type KeyForm = { key: string } | { keyBase64: string };

/** A listed key: its form, or for a key too long to read, its size and its prefix. */
export type ListedKey =
  | KeyForm
  | ({ tooLong: true; size: number } & ({ keyPrefix: string } | { keyPrefixBase64: string }));

/** The refusal of a key given twice or not at all. */
export const KEY_BOTH_TEXT = 'Give the key as key (UTF-8 text) or keyBase64, not both.';
export const KEY_NONE_TEXT = 'Give the key as key (UTF-8 text) or keyBase64.';
export const KEY_TOO_LONG_TEXT = 'This key is over 2 KiB. redis_read_key reads keys up to 2 KiB.';

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** A format character: invisible, or one that changes the order of the text around it. */
const FORMAT = /^\p{Cf}$/u;

/** Whether `text` holds a control character or a format character, which its text would hide. */
function hidesCharacters(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || FORMAT.test(char)) return true;
  }
  return false;
}

/** The text of `bytes` when it is plain UTF-8 text, else null. */
function plainText(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = strict.decode(bytes);
  } catch {
    return null;
  }
  return hidesCharacters(text) ? null : text;
}

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** A key's form: its text when it is plain text, else its base64. */
export function keyFormOf(bytes: Uint8Array): KeyForm {
  const text = plainText(bytes);
  return text === null ? { keyBase64: toBase64(bytes) } : { key: text };
}

/** The first `limit` bytes of `bytes`, ending on a UTF-8 character's boundary when it is text. */
function prefixOf(bytes: Uint8Array, limit: number): Uint8Array {
  let end = Math.min(limit, bytes.length);
  // A continuation byte (10xxxxxx) starts no character: step back to one that does.
  while (end > 0 && end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

/** A listed key from its base64: whole, or for a key over 2 KiB its size and its prefix. */
export function listedKeyOf(base64: string): ListedKey {
  const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
  if (bytes.length <= KEY_READ_BYTES) return keyFormOf(bytes);
  const prefix = prefixOf(bytes, KEY_PREFIX_BYTES);
  const text = plainText(prefix);
  return {
    tooLong: true,
    size: bytes.length,
    ...(text === null ? { keyPrefixBase64: toBase64(prefix) } : { keyPrefix: text })
  };
}

/** Canonical base64: what `Buffer` writes for the bytes it reads. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The bytes an input names, or the words of its refusal. */
export function keyBytesOf(args: {
  key?: string | undefined;
  keyBase64?: string | undefined;
}): Uint8Array | { error: string } {
  if (args.key !== undefined && args.keyBase64 !== undefined) return { error: KEY_BOTH_TEXT };
  if (args.key !== undefined) {
    const bytes = new TextEncoder().encode(args.key);
    return bytes.length > KEY_READ_BYTES ? { error: KEY_TOO_LONG_TEXT } : bytes;
  }
  if (args.keyBase64 === undefined) return { error: KEY_NONE_TEXT };
  const bytes = Buffer.from(args.keyBase64, 'base64');
  if (!BASE64.test(args.keyBase64) || bytes.toString('base64') !== args.keyBase64) {
    return { error: 'keyBase64 is not canonical base64.' };
  }
  return bytes.length > KEY_READ_BYTES ? { error: KEY_TOO_LONG_TEXT } : new Uint8Array(bytes);
}
