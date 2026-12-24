import { countBucket, trackEvent } from '@renderer/utils/telemetry';

/**
 * Counting interactions too frequent to send one event each: shortcuts, autocomplete acceptances
 * and palette use. This emits one event per distinct action per window, with a bucketed count.
 * `action` stays a property value, not a key, so Mixpanel's top-N works and a new shortcut needs no
 * schema change; volume is bounded by distinct actions, under ten in practice.
 *
 * The window is `WINDOW_MS` of active use: the timer starts at the first interaction after a flush,
 * so an idle app sends nothing, and `flushNow` reports a session that ends early.
 */

const WINDOW_MS = 10 * 60 * 1000;

type RollupEvent = 'shortcut:used' | 'autocomplete:accepted' | 'palette:used';

/** `event → key → count`. The key is the action id, or the completion kind. */
const counts = new Map<RollupEvent, Map<string, number>>();

let windowStartedAt: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Autocomplete's `kind` is a closed set the schema enforces; anything else becomes `other`. */
const COMPLETION_KINDS = new Set(['field', 'operator', 'stage', 'collection', 'method', 'snippet']);

function scheduleFlush(): void {
  if (timer !== null) return;
  windowStartedAt = Date.now();
  timer = setTimeout(() => {
    timer = null;
    flushNow();
  }, WINDOW_MS);
  // A pending flush must not hold a test runner or a closing window open.
  (timer as unknown as { unref?: () => void }).unref?.();
}

function note(event: RollupEvent, key: string): void {
  const forEvent = counts.get(event) ?? new Map<string, number>();
  forEvent.set(key, (forEvent.get(key) ?? 0) + 1);
  counts.set(event, forEvent);
  scheduleFlush();
}

/** One keyboard shortcut fired. `commandId` is the app's own id, never the keys pressed. */
export function noteShortcut(commandId: string): void {
  note('shortcut:used', commandId);
}

/** One completion accepted. The kind, never the text that was inserted. */
export function noteAutocompleteAccepted(kind: string): void {
  note('autocomplete:accepted', COMPLETION_KINDS.has(kind) ? kind : 'other');
}

/** One command run from the palette. */
export function notePaletteAction(commandId: string): void {
  note('palette:used', commandId);
}

/**
 * Send what has accumulated and start a fresh window.
 *
 * Safe to call when nothing happened: it returns without sending. Called by the timer, and worth
 * calling when the window is going away — a lost window is a lost ten minutes, not a lost session.
 */
export function flushNow(): void {
  if (counts.size === 0) return;

  // Round UP, so a window of any length reports at least one minute rather than zero. The schema
  // in the sidecar refuses a zero, which would otherwise drop the whole event.
  const elapsedMs = windowStartedAt === null ? WINDOW_MS : Date.now() - windowStartedAt;
  const windowMinutes = Math.min(60, Math.max(1, Math.ceil(elapsedMs / 60_000)));

  for (const [event, perKey] of counts) {
    for (const [key, count] of perKey) {
      const bucket = countBucket(count);
      if (event === 'autocomplete:accepted') {
        trackEvent(event, {
          kind: key as
            | 'field'
            | 'operator'
            | 'stage'
            | 'collection'
            | 'method'
            | 'snippet'
            | 'other',
          count_bucket: bucket,
          window_minutes: windowMinutes
        });
      } else {
        trackEvent(event, { action: key, count_bucket: bucket, window_minutes: windowMinutes });
      }
    }
  }

  counts.clear();
  windowStartedAt = null;
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

/** Test seam. Drops what has accumulated without sending it. */
export function resetRollup(): void {
  counts.clear();
  windowStartedAt = null;
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}
