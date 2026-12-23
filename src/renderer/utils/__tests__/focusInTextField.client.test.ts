import { focusInTextField } from '@renderer/utils/focusInTextField';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(() => {
  document.body.innerHTML = '';
});

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

describe('focusInTextField', () => {
  it('is true for the text-entry inputs, a textarea and an editable element', () => {
    expect(focusInTextField(mount('<input type="text">'))).toBe(true);
    expect(focusInTextField(mount('<input type="search">'))).toBe(true);
    expect(focusInTextField(mount('<input>'))).toBe(true);
    expect(focusInTextField(mount('<textarea></textarea>'))).toBe(true);
    const editable = mount('<div contenteditable="true"></div>');
    // happy-dom does not derive `isContentEditable` from the attribute.
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    expect(focusInTextField(editable)).toBe(true);
  });

  it('is false for inputs with no field undo to protect', () => {
    for (const type of ['range', 'checkbox', 'radio', 'button', 'submit', 'color']) {
      expect(focusInTextField(mount(`<input type="${type}">`))).toBe(false);
    }
  });

  it('is true anywhere inside a Monaco editor, whatever element takes the input', () => {
    // Chromium's Monaco takes input through an EditContext `div`, which no tag check sees.
    const editor = mount(
      '<div class="monaco-editor"><div class="native-edit-context"></div></div>'
    );
    expect(focusInTextField(editor.firstElementChild)).toBe(true);
  });

  it('is false for a button, the body and a non-element target', () => {
    expect(focusInTextField(mount('<button type="button">Run</button>'))).toBe(false);
    expect(focusInTextField(document.body)).toBe(false);
    expect(focusInTextField(window)).toBe(false);
    expect(focusInTextField(null)).toBe(false);
  });
});
