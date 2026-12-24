/**
 * Where a pasted key name came from. Go to key, Rename and New Key's Key
 * read the display form (`\xNN`, `\\`), and Copy Name writes a key's raw text. So the app keeps
 * the last raw key name it wrote to the clipboard, with its bytes. A paste whose text is that copy
 * writes the display form of those bytes, so it names the same key. Any other paste, such as a
 * copy of a field, Copy Value Escaped or a text from another app, is left as the browser does it:
 * it reads as typed.
 *
 * The memory is this window's: a Copy Name in another window pastes as typed here.
 */
import { redisBytesText } from '@shared/providers/redis/redisBytesText';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';

let last: { text: string; base64: string } | null = null;

/** Records a raw key name the app wrote to the clipboard: its text and its bytes as base64. */
export function noteKeyNameCopy(text: string, base64: string): void {
  last = { text, base64 };
}

/** Forgets the last key name copy: the app or a key field wrote something else to the clipboard. */
export function forgetKeyNameCopy(): void {
  last = null;
}

/**
 * The display form of a pasted text when it is the last key name the app copied, else null: the
 * paste is then left as the browser does it.
 */
export function keyNamePasteText(text: string): string | null {
  if (last === null || last.text !== text) return null;
  return redisBytesText(bytesOfBase64(last.base64));
}
