/**
 * The events the renderer may send, and the exact shape of each. A renderer payload is built in the
 * layer that holds collection names, field names and query text, so the channel is closed at both
 * ends: `telemetryRouter` rejects a name not in this map, and each event's schema strips undeclared
 * properties (`{ view: 'tree', collectionName: 'customers' }` sends only `view`). Every schema is
 * enums, booleans and bucket strings; a free-text property needs a reason that survives
 * `guides/telemetry-tracking.md`.
 */
import { z } from 'zod';
import { TelemetryEvents } from './events';

const countBucket = z.enum(['1', '2-5', '6-20', '21-100', '>100']);

/**
 * The result views, spelled as `ResultViewType` in `shared/types.ts` spells them.
 *
 * Not a tidied-up list: `raw`, `visual` and `advanced_explain` are the app's own names, and a
 * telemetry enum that renamed them would need translating back every time somebody read a report.
 */
const resultView = z.enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart']);

export const RENDERER_EVENT_SCHEMAS = {
  [TelemetryEvents.RESULT_VIEW_CHANGED]: z.object({ view: resultView }),

  /**
   * No `verbosity` or `used_index`: the call site runs `explain: true` and knows neither. The
   * verbosity is not a choice the UI offers, and the plan shape varies enough that reading an
   * index out of it is a guess. `success` is what this site actually knows, and the event answers
   * whether anybody reaches for explain at all.
   */
  [TelemetryEvents.EXPLAIN_OPENED]: z.object({ success: z.boolean() }),

  /**
   * `mode` names the two paths the app actually has. An edit is either saved in place, or opened
   * as a new query tab holding generated code, which the user then runs themselves. `started` is
   * the honest word for the second, because this event cannot know whether they ran it.
   *
   * `provider` is `mongodb` only: MongoDB's result viewer sends the two document events, and a SQL
   * grid's apply is `mutation:applied` from the sidecar.
   */
  [TelemetryEvents.DOCUMENT_EDITED]: z.object({
    provider: z.literal('mongodb'),
    mode: z.enum(['inline_saved', 'tab_started'])
  }),

  [TelemetryEvents.DOCUMENT_DELETED]: z.object({
    provider: z.literal('mongodb'),
    count_bucket: countBucket
  }),

  /** `stage` is a MongoDB stage name such as `$match`. Never a field the pipeline references. */
  [TelemetryEvents.AGG_BUILDER_STAGE_ADDED]: z.object({ stage: z.string().max(40) }),

  [TelemetryEvents.CLUSTER_MONITOR_OPENED]: z.object({}),

  [TelemetryEvents.USERS_OPENED]: z.object({}),

  /**
   * No `panel_count`: the split site does not know the count, and the only way to fill it is a
   * constant. A property that always answers the same thing looks like data and is not.
   * `direction` alone answers whether people split and which way.
   */
  [TelemetryEvents.PANEL_SPLIT]: z.object({
    direction: z.enum(['horizontal', 'vertical'])
  }),

  [TelemetryEvents.WINDOW_DETACHED]: z.object({}),

  // One event per DISTINCT action per window, never one per use. `action` stays a property
  // VALUE so a report can break down by it and rank the top ones without a query per key.

  [TelemetryEvents.SHORTCUT_USED]: z.object({
    /** A command id from the app's own keybinding registry. */
    action: z.string().max(60),
    count_bucket: countBucket,
    window_minutes: z.number().int().min(1).max(60)
  }),

  [TelemetryEvents.AUTOCOMPLETE_ACCEPTED]: z.object({
    kind: z.enum(['field', 'operator', 'stage', 'collection', 'method', 'snippet', 'other']),
    count_bucket: countBucket,
    window_minutes: z.number().int().min(1).max(60)
  }),

  [TelemetryEvents.PALETTE_USED]: z.object({
    action: z.string().max(60),
    count_bucket: countBucket,
    window_minutes: z.number().int().min(1).max(60)
  })
} as const;

export type RendererEventName = keyof typeof RENDERER_EVENT_SCHEMAS;

/** The allowlist, as the router's own enum. */
export const RENDERER_EVENT_NAMES = Object.keys(RENDERER_EVENT_SCHEMAS) as [
  RendererEventName,
  ...RendererEventName[]
];
