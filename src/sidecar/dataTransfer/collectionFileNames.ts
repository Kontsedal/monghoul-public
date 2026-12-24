/**
 * A collection's file name in a database export, and back.
 *
 * MongoDB allows `/`, `..` and `:` in a collection name. Used raw, `a/../b` would write outside the
 * chosen directory, `a:b` would write an NTFS alternate data stream, and `CON` would fail on
 * Windows. So a name becomes a file name with these percent-encoded: `%`, the Windows-reserved
 * `< > : " / \ | ? *`, the control characters, a leading `.`, a trailing `.` or space, and the
 * first character of a reserved device name. The import decodes `%XX`, and a file name with no
 * `%` reads as written.
 *
 * A name whose encoded form passes 200 bytes is shortened: whole encoded pieces up to the limit,
 * then `~` and 16 hex digits of its SHA-256, so two long names never share a file and a file
 * name stays under every file system's 255-byte limit with its extension. The import
 * reads such a file back under the shortened name.
 */
import { createHash } from 'node:crypto';

/** The encoded name's limit in UTF-8 bytes, leaving room for an extension. */
const MAX_BYTES = 200;

const RESERVED = new Set(['%', '<', '>', ':', '"', '/', '\\', '|', '?', '*']);
/** CON, PRN, AUX, NUL, COM1-COM9, LPT1-LPT9: in any case, with or without an extension. */
const DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

const encode = (char: string) =>
  [...new TextEncoder().encode(char)]
    .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`)
    .join('');

/**
 * The file name (without its extension) that holds `collectionName`. `taken` holds the lower-case
 * file names already used in the run: Windows and macOS compare file names without case, so
 * `Users` and `users` would share one file and the second would overwrite the first. On such a
 * clash every character of the name but the digits is percent-encoded. That form holds only
 * digits and `%XX` escapes, so two names that differ give two file names that differ in any
 * case, and the import decodes it back. The answer joins `taken`.
 */
export function fileNameOfCollection(collectionName: string, taken?: Set<string>): string {
  const plain = encodedName(collectionName, false);
  if (!taken) return plain;
  let name = plain;
  if (taken.has(name.toLowerCase())) name = encodedName(collectionName, true);
  // Only a name shortened with its hash can clash again.
  if (taken.has(name.toLowerCase())) {
    name = `${name}~${createHash('sha256').update(collectionName).digest('hex').slice(0, 16)}`;
  }
  taken.add(name.toLowerCase());
  return name;
}

function encodedName(collectionName: string, every: boolean): string {
  const chars = [...collectionName];
  const out = chars.map((char, at) => {
    const code = char.codePointAt(0) ?? 0;
    if (RESERVED.has(char) || code < 0x20 || code === 0x7f) return encode(char);
    if (every && !(char >= '0' && char <= '9')) return encode(char);
    if (at === 0 && char === '.') return encode(char);
    if (at === chars.length - 1 && (char === '.' || char === ' ')) return encode(char);
    return char;
  });
  if (DEVICE.test(collectionName) && out.length > 0) out[0] = encode(chars[0] as string);
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const encoded = out.join('');
  if (bytes(encoded) <= MAX_BYTES) return encoded;
  const suffix = `~${createHash('sha256').update(collectionName).digest('hex').slice(0, 16)}`;
  let kept = '';
  for (const piece of out) {
    if (bytes(kept + piece) + suffix.length > MAX_BYTES) break;
    kept += piece;
  }
  return kept + suffix;
}

/** The collection name a file name (without its extension) holds; `%XX` decodes. */
export function collectionOfFileName(fileName: string): string {
  if (!fileName.includes('%')) return fileName;
  try {
    return decodeURIComponent(fileName);
  } catch {
    // A `%` with no valid escape after it: the name as written.
    return fileName;
  }
}
