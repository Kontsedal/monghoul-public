/**
 * The rule for what `monacoSetup`'s `window` error listener may swallow.
 *
 * The case that matters is the third one. Two of the three messages are generic: `Cannot read
 * properties of undefined (reading 'domNode')` is something any code in the renderer can throw. A
 * listener that matched on the message alone would `preventDefault()` a real bug outside Monaco,
 * and it would vanish: no console error, no crash screen, an app that looks fine and is not. The
 * suppression exists to stop the editor blinking during a tab drag, which is a much smaller problem
 * than hiding a crash.
 *
 * These are pure-function cases on purpose. The predicate is its own module with no
 * `monaco-editor` import precisely so it can be tested without a 3.6 MB chunk and without
 * driving a module-scope side effect.
 */
import {
  isMonacoFrame,
  shouldSuppressMonacoError,
  suppressMonacoWorkerNoise
} from '@renderer/editor/monacoErrorFilter';
import { describe, expect, it, vi } from 'vitest';

const MONACO_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'domNode')",
  '    at ViewLines.render (monaco-vendor-D4f8Ka2b.js:1:88213)',
  '    at ViewController._actualRender (monaco-D9x1Qa7c.js:1:41002)'
].join('\n');

const APP_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'domNode')",
  '    at TreeRow.measure (tableView-Bk91mz2f.js:1:9921)',
  '    at commitHookEffectListMount (react-dom-C2p0Xq1a.js:1:220441)'
].join('\n');

describe('shouldSuppressMonacoError', () => {
  it("swallows Monaco's own disposal message wherever it comes from", () => {
    // `InstantiationService` is Monaco's string and nothing else in the tree produces it, so it
    // does not need corroboration — and it genuinely arrives without a useful stack sometimes,
    // from an animation frame after the editor is gone.
    expect(shouldSuppressMonacoError('InstantiationService has been disposed', undefined)).toBe(
      true
    );
    expect(shouldSuppressMonacoError('InstantiationService has been disposed', APP_STACK)).toBe(
      true
    );
  });

  it('swallows the generic disposal errors when they come from a Monaco frame', () => {
    expect(
      shouldSuppressMonacoError(
        "Cannot read properties of undefined (reading 'domNode')",
        MONACO_STACK
      )
    ).toBe(true);
    expect(
      shouldSuppressMonacoError("Cannot read properties of null (reading 'domNode')", MONACO_STACK)
    ).toBe(true);
  });

  it('does NOT swallow the same message from application code', () => {
    // The whole point. Identical message, different origin — this one is a real bug and has to
    // reach the console and the crash handler. Red if the stack check is dropped.
    expect(
      shouldSuppressMonacoError(
        "Cannot read properties of undefined (reading 'domNode')",
        APP_STACK
      )
    ).toBe(false);
  });

  it('does NOT swallow a generic message with no stack at all', () => {
    // An error that cannot say where it came from is exactly the one not to hide.
    expect(
      shouldSuppressMonacoError(
        "Cannot read properties of undefined (reading 'domNode')",
        undefined
      )
    ).toBe(false);
    expect(
      shouldSuppressMonacoError("Cannot read properties of undefined (reading 'domNode')", '')
    ).toBe(false);
  });

  it('leaves unrelated errors alone whatever the stack says', () => {
    // A Monaco frame is permission to suppress a KNOWN message, not a blanket exemption.
    expect(shouldSuppressMonacoError('Network request failed', MONACO_STACK)).toBe(false);
    expect(shouldSuppressMonacoError('', MONACO_STACK)).toBe(false);
  });
});

describe('isMonacoFrame', () => {
  it('recognises the dev paths and all three production chunk names', () => {
    // The production names come from `vite.config.ts:270,316,320`; the dev ones are what the
    // unbundled ESM and the vite dep cache look like.
    expect(isMonacoFrame('at x (monaco-editor/esm/vs/editor/editor.api.js:1:1)')).toBe(true);
    expect(isMonacoFrame('at x (/node_modules/.vite/deps/monaco-editor.js:1:1)')).toBe(true);
    expect(isMonacoFrame('at x (monaco-Ab12Cd34.js:1:1)')).toBe(true);
    expect(isMonacoFrame('at x (monaco-vendor-Ab12Cd34.js:1:1)')).toBe(true);
    expect(isMonacoFrame('at x (monaco-language-features-Ab12Cd34.js:1:1)')).toBe(true);
  });

  it('does not recognise an app frame, an empty stack or a missing one', () => {
    expect(isMonacoFrame('at x (tableView-Bk91mz2f.js:1:1)')).toBe(false);
    expect(isMonacoFrame('')).toBe(false);
    expect(isMonacoFrame(undefined)).toBe(false);
  });
});

/**
 * The `console.error` suppression is refcounted around an editor's lifetime, not installed for the
 * life of the process: a module-scope patch that never restored would sit in front of every other
 * caller's `console.error` forever, including in a window with no editor open.
 *
 * These cases are why the refcount exists: two editors must not have the first unmount restore the
 * console out from under the second.
 */
describe('suppressMonacoWorkerNoise', () => {
  it('swallows only the two handshake lines, and restores the console on release', () => {
    const original = vi.fn();
    const saved = console.error;
    console.error = original;
    try {
      const release = suppressMonacoWorkerNoise();
      expect(console.error).not.toBe(original);

      console.error('Missing requestHandler or method: findDocumentColors');
      console.error('Missing requestHandler or method: resetSchema');
      expect(original).not.toHaveBeenCalled();

      console.error('a real error');
      expect(original).toHaveBeenCalledTimes(1);
      expect(original).toHaveBeenCalledWith('a real error');

      release();
      expect(console.error).toBe(original);
    } finally {
      console.error = saved;
    }
  });

  it('holds the patch until the LAST editor releases it', () => {
    const original = vi.fn();
    const saved = console.error;
    console.error = original;
    try {
      const releaseA = suppressMonacoWorkerNoise();
      const releaseB = suppressMonacoWorkerNoise();

      releaseA();
      // Still patched: editor B is open.
      expect(console.error).not.toBe(original);
      console.error('Missing requestHandler or method: resetSchema');
      expect(original).not.toHaveBeenCalled();

      releaseB();
      expect(console.error).toBe(original);
    } finally {
      console.error = saved;
    }
  });

  it('leaves a later patch alone rather than clobbering it', () => {
    const original = vi.fn();
    const saved = console.error;
    console.error = original;
    try {
      const release = suppressMonacoWorkerNoise();
      // Something else patches after us — a test harness, a logger.
      const theirs = vi.fn();
      console.error = theirs;

      release();
      // Ours is gone from the chain, so putting `original` back would delete THEIR patch.
      expect(console.error).toBe(theirs);
    } finally {
      console.error = saved;
    }
  });
});
