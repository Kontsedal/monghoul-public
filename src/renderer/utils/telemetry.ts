import { trpcClient } from '@renderer/platform/client';
import type { ResultViewType } from '@shared/types';

/**
 * Send one renderer telemetry event: what a person does in the UI (switching a result view), which
 * the sidecar's own events cannot see. The sidecar is the authority: `telemetryRouter` accepts only
 * the names in `sidecar/telemetry/rendererEvents.ts` and strips undeclared properties with each
 * event's zod schema, so the map below only catches typos; on disagreement the sidecar drops the
 * event. Fire and forget: nothing throws, nothing is awaited, a failed send is silent.
 */

type CountBucket = '1' | '2-5' | '6-20' | '21-100' | '>100';

/** Every renderer event, with the payload the sidecar's schema will accept for it. */
type RendererEvents = {
  'result:view_changed': { view: ResultViewType };
  'explain:opened': { success: boolean };
  'document:edited': { provider: 'mongodb'; mode: 'inline_saved' | 'tab_started' };
  'document:deleted': { provider: 'mongodb'; count_bucket: CountBucket };
  'agg_builder:stage_added': { stage: string };
  'cluster_monitor:opened': Record<string, never>;
  'users:opened': Record<string, never>;
  'panel:split': { direction: 'horizontal' | 'vertical' };
  'window:detached': Record<string, never>;
  'shortcut:used': { action: string; count_bucket: CountBucket; window_minutes: number };
  'autocomplete:accepted': {
    kind: 'field' | 'operator' | 'stage' | 'collection' | 'method' | 'snippet' | 'other';
    count_bucket: CountBucket;
    window_minutes: number;
  };
  'palette:used': { action: string; count_bucket: CountBucket; window_minutes: number };
};

/**
 * No sidecar exists under Vitest, and `trpcClient` is a lazy proxy whose first property access
 * throws `Bridge not initialized`. Same seam and same reasoning as `utils/logger.ts`.
 */
const FORWARD_TO_MAIN = import.meta.env.MODE !== 'test';

export function trackEvent<E extends keyof RendererEvents>(
  event: E,
  properties: RendererEvents[E]
): void {
  if (!FORWARD_TO_MAIN) return;
  try {
    trpcClient.telemetry.track.mutate({ event, properties }).catch(() => {
      // A dropped measurement is not worth a word to the user.
    });
  } catch {
    // `getTrpcUrl()` throws before the bridge is up. Nothing to do and nothing to report.
  }
}

/**
 * Bucket a count of interactions.
 *
 * A value this does not produce is refused by the sidecar's `countBucket` schema
 * (`rendererEvents.ts`), which is the check that matters.
 */
export function countBucket(count: number): CountBucket {
  if (count <= 1) return '1';
  if (count <= 5) return '2-5';
  if (count <= 20) return '6-20';
  if (count <= 100) return '21-100';
  return '>100';
}
