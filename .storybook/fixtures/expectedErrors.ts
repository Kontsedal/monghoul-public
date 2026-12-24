/**
 * The console errors a scene expects. A scene that fails a call on purpose (`mockError`) makes the
 * app log that failure, as it should, and `bun run shot` and `visual:check` fail a story on any
 * console error. While the scene is mounted, an error line that holds one of `texts` goes to
 * `console.warn` with an `expected:` mark instead, so every error the scene did not ask for still
 * fails the run. Answers the undo.
 */
export function expectConsoleErrors(texts: readonly string[]): () => void {
  if (texts.length === 0) return () => {};
  const original = console.error;
  console.error = (...args: unknown[]) => {
    const line = args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' ');
    if (texts.some((text) => line.includes(text))) {
      console.warn('expected:', ...args);
      return;
    }
    original(...args);
  };
  return () => {
    console.error = original;
  };
}
