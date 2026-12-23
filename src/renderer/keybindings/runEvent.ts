/**
 * The event a command handler gets when a menu or the palette runs it (`executeCommand`), as
 * opposed to a key press. A handler that has nothing to act on takes a key press anyway, so
 * Ctrl+R or Ctrl+W never reaches the WebView, but declines a run, so the palette can say that
 * nothing ran. The `result.*` handlers decline every key press, because
 * the focused view's own key handler acts on those.
 */
const RUN_EVENT_TYPE = 'monghoul:run';

export function runEvent(): KeyboardEvent {
  return new KeyboardEvent(RUN_EVENT_TYPE);
}

export function isRunEvent(e: KeyboardEvent): boolean {
  return e.type === RUN_EVENT_TYPE;
}
