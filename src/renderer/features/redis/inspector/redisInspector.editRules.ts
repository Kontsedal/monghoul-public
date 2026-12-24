/**
 * Which parts of a key the inspector may edit. Pure, with words for each refusal's `title`. The
 * route's `write` says whether profile and build allow writes. A cell is editable when it is exact
 * uncut UTF-8 (bytes and cut cells go to the console). A string is editable when fully read, text,
 * and under 256 KiB (so its quoted text fits a plan's 1 MiB). A JSON key edits as its whole
 * document, not a path read. Per type: hash set, add and delete a field; list set an item; set add
 * and remove a member; zset set a score, add and remove; stream add and delete an entry; string and
 * JSON set the value.
 */
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import type { SqlCell } from '@shared/providers/tabular';
import type { RedisInspectorState } from './redisBrowser.inspector';

export type RedisEditType = 'hash' | 'list' | 'set' | 'zset' | 'stream' | 'string' | 'json';

export const READ_ONLY_EDIT_TEXT = 'This connection is read-only.';
export const UNKNOWN_WRITE_EDIT_TEXT =
  "This connection's access mode is not known. Reopen the tab to read it again.";
export const BINARY_EDIT_TEXT = 'Binary value. Edit it in the console.';
export const CUT_EDIT_TEXT = 'This value is cut. Edit it in the console.';
export const PART_EDIT_TEXT = 'Read the whole document to edit it.';
export const LARGE_EDIT_TEXT = 'This value is 256 KiB or more. Edit it in the console.';
export const OFF_PAGE_TEXT = 'The row is not on this page.';
export const CARRIAGE_RETURN_TEXT =
  'The value has carriage returns that an edit would change into line breaks. Edit it in the console.';

/** Every line break of `text` is CRLF, with no lone CR or LF. */
export const allCrlf = (text: string) => /\r\n/.test(text) && !/\r(?!\n)|(?<!\r)\n/.test(text);

/**
 * A text with a carriage return that is not part of an all-CRLF text. A text box turns it into a
 * line break, so the cell editor and the form refuse it. An all-CRLF text keeps
 * its CRLF: each edit writes its line breaks back as CRLF.
 */
export const textBoxChangesCr = (text: string) => /\r/.test(text) && !allCrlf(text);

/** The most bytes of a string or a JSON document the inspector edits. */
export const EDIT_VALUE_BYTES = 256 * 1024;

/** The plan type of a key's type word, or null for a type with no plan. */
export function editTypeOf(type: string | undefined): RedisEditType | null {
  switch (type) {
    case 'hash':
    case 'list':
    case 'set':
    case 'zset':
    case 'stream':
    case 'string':
      return type;
    case 'ReJSON-RL':
      return 'json';
    default:
      return null;
  }
}

/** Why the inspector stages no change of this key now, or null. */
export function keyEditRefusal(
  state: RedisInspectorState | null,
  write: RedisInspectorWrite
): string | null {
  if (write === 'read-only') return READ_ONLY_EDIT_TEXT;
  // A key still reading has no access mode yet: it waits.
  if (state?.answer !== 'ok' || state.phase !== 'done') return 'Wait until the key is read.';
  if (write === 'unknown') return UNKNOWN_WRITE_EDIT_TEXT;
  if (editTypeOf(state.type ?? state.fact?.type) === null)
    return 'This type has no edits. Use the console.';
  return null;
}

/** A cell's exact text, or the words of why it is read only. */
export function cellText(cell: SqlCell | undefined): { text: string } | { refusal: string } {
  if (typeof cell === 'string') return { text: cell };
  if (cell === null || cell === undefined) return { refusal: 'This cell is empty.' };
  return { refusal: cell.kind === 'bytes' ? BINARY_EDIT_TEXT : CUT_EDIT_TEXT };
}

/** The base64 of a text's UTF-8 bytes. */
export function base64OfText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The text of base64 bytes, for the staged list; a value that is no UTF-8 shows its size. */
export function textOfBase64(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  try {
    // A leading BOM is part of the value.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return `<${bytes.length} ${bytes.length === 1 ? 'byte' : 'bytes'}>`;
  }
}
