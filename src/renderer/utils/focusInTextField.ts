/**
 * Whether a key event belongs to the text field it came from rather than to the view around it.
 *
 * A text field owns its own Ctrl+Z, the browser's field undo. A view-level undo that took the key
 * there would undo a view change while the user meant to undo their typing.
 *
 * TEXT-ENTRY inputs only: a range, checkbox or radio has no field undo to protect, and a just
 * released slider is exactly where the focus sits when a person reaches for Ctrl+Z. A Monaco
 * editor counts as a text field whatever element it takes input through, which is a `textarea` or,
 * on Chromium, an EditContext `div` that no tag check would see.
 */
const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'color']);

export function focusInTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('.monaco-editor')) return true;
  if (target.tagName === 'INPUT') {
    return !NON_TEXT_INPUT_TYPES.has((target as HTMLInputElement).type);
  }
  return target.tagName === 'TEXTAREA' || target.isContentEditable;
}
