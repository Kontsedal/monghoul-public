/**
 * A paste and a copy in a key name field: Go to key, Rename and New Key's Key. The fields read the
 * display form (`\xNN`, `\\`). A paste of the last key name the app
 * copied (Copy Name) writes the display form of that key's bytes, so it names the same key. Any
 * other paste is left to the browser and reads as typed, so a field's own text, Copy Value
 * Escaped and a text from another app keep their escapes. A copy or a cut in the field forgets
 * the app's last key name copy.
 */
import {
  forgetKeyNameCopy,
  keyNamePasteText
} from '@renderer/features/redis/keyActions/redisKeyClipboard';
import type { ClipboardEvent } from 'react';

export function pasteKeyName(
  event: ClipboardEvent<HTMLInputElement>,
  set: (value: string) => void
): void {
  const text = event.clipboardData.getData('text/plain');
  const shown = keyNamePasteText(text);
  if (shown === null || shown === text) return;
  event.preventDefault();
  const input = event.currentTarget;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  set(input.value.slice(0, start) + shown + input.value.slice(end));
  // The caret goes after the pasted text, as a paste of the browser puts it.
  const caret = start + shown.length;
  requestAnimationFrame(() => {
    if (document.activeElement === input) input.setSelectionRange(caret, caret);
  });
}

/** A copy or a cut of a key field's own text: a later paste of it reads as typed. */
export const copyKeyName = (): void => forgetKeyNameCopy();
