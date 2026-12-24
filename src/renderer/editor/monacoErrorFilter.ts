/**
 * Which uncaught errors `monacoSetup` may swallow. A module with no `monaco-editor` import, so the
 * rule is testable without the 3.6 MB chunk.
 *
 * Monaco fires disposal errors from animation frames that outlive an editor (a tab drag, a stage
 * reorder), and `monacoSetup` prevents them from showing as crashes. Two of the messages are
 * generic (`Cannot read properties of undefined (reading 'domNode')`), so matched on the message
 * alone they would hide a real bug anywhere. Those must also come from a Monaco frame;
 * `InstantiationService has been disposed` is Monaco's own and matches by message.
 *
 * A frame is Monaco's when `/monaco/i` matches the stack: the dev paths, the three production
 * chunks named in `vite.config.ts`, and our `monacoViewer` and `monacoSetup` frames. No stack means
 * no suppression.
 */

/** Monaco's own string — nothing else in the tree produces it. */
const MONACO_ONLY_MESSAGES = ['InstantiationService has been disposed'];

/**
 * Real Monaco disposal errors, phrased generically enough that any code could produce them.
 * These need corroborating evidence from the stack.
 */
const GENERIC_DISPOSAL_MESSAGES = [
  "Cannot read properties of undefined (reading 'domNode')",
  "Cannot read properties of null (reading 'domNode')"
];

export function isMonacoFrame(stack: string | undefined): boolean {
  return typeof stack === 'string' && /monaco/i.test(stack);
}

/**
 * `true` when this uncaught error is a known-harmless Monaco teardown and may be suppressed.
 */
export function shouldSuppressMonacoError(message: string, stack: string | undefined): boolean {
  if (MONACO_ONLY_MESSAGES.some((known) => message.includes(known))) return true;
  if (!GENERIC_DISPOSAL_MESSAGES.some((known) => message.includes(known))) return false;
  return isMonacoFrame(stack);
}

/**
 * The two `console.error` lines Monaco's worker handshake emits. `findDocumentColors` and
 * `resetSchema` are JSON language-service methods and the workers are bundled, so the cause is
 * which worker answers a `json` request, not yet settled. The suppression is refcounted around the
 * editor's lifetime (`suppressMonacoWorkerNoise`).
 */
const MONACO_WORKER_NOISE = [
  'Missing requestHandler or method: findDocumentColors',
  'Missing requestHandler or method: resetSchema'
];

/** Whether a `console.error` argument list is one of Monaco's two worker-handshake lines. */
function isMonacoWorkerNoise(first: unknown): boolean {
  const message = typeof first === 'string' ? first : String(first ?? '');
  return MONACO_WORKER_NOISE.some((known) => message.includes(known));
}

/**
 * Suppress the two worker lines while an editor is mounted. A patch that never restored
 * `console.error` would sit in front of every caller for the life of the process. `useMonacoEditor`
 * calls this on mount and the restore on unmount; the count keeps two editors from undoing each
 * other. The restore puts the original back only if our wrapper is still installed.
 */
let suppressorCount = 0;
let originalConsoleError: typeof console.error | null = null;
let installedWrapper: typeof console.error | null = null;

export function suppressMonacoWorkerNoise(): () => void {
  if (typeof window === 'undefined') return () => {};

  suppressorCount += 1;
  if (suppressorCount === 1) {
    const original = console.error;
    originalConsoleError = original;
    installedWrapper = (...args: unknown[]) => {
      if (isMonacoWorkerNoise(args[0])) return;
      original.apply(console, args);
    };
    console.error = installedWrapper;
  }

  return () => {
    suppressorCount = Math.max(0, suppressorCount - 1);
    if (suppressorCount > 0) return;
    if (originalConsoleError && console.error === installedWrapper) {
      console.error = originalConsoleError;
    }
    originalConsoleError = null;
    installedWrapper = null;
  };
}
