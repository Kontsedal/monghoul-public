import { z } from 'zod';
import { logger } from '../platform/logger';
import { procedure, router } from '../trpc';
import { RENDERER_EVENT_NAMES, RENDERER_EVENT_SCHEMAS } from './rendererEvents';
import { getTelemetry } from './telemetryService';

/**
 * The renderer's one way to send a telemetry event, for actions only the renderer sees (such as
 * switching a result view). It is the only procedure that forwards a renderer-composed payload, so
 * both gates are enforced here: `event` is an enum of `RENDERER_EVENT_NAMES`, and the properties
 * are parsed with the event's own schema, which strips undeclared keys (`{ view: 'tree', dbName:
 * 'sales' }` sends only `view`). A payload that fails is dropped and logged at debug. It returns
 * void and throws nothing.
 */
export function createTelemetryRouter() {
  return router({
    track: procedure
      .input(
        z.object({
          event: z.enum(RENDERER_EVENT_NAMES),
          // Parsed a second time below, by the schema for this particular event. Accepting a
          // loose record here and narrowing there keeps one procedure rather than twenty.
          properties: z.record(z.string(), z.unknown()).optional()
        })
      )
      .mutation(({ input }) => {
        const schema = RENDERER_EVENT_SCHEMAS[input.event];
        const parsed = schema.safeParse(input.properties ?? {});

        if (!parsed.success) {
          logger.debug(
            { event: input.event, issues: parsed.error.issues.map((i) => i.path.join('.')) },
            'Renderer telemetry event did not match its schema; dropped'
          );
          return;
        }

        // `parsed.data`, never `input.properties`. The stripped object is the point.
        getTelemetry().track(input.event, parsed.data);
      }),

    /**
     * Context, not an event: it sets two properties that ride on every later event, like
     * `app_version`. Still closed: `theme` is an id capped at 64 characters and `mode` an enum, so
     * neither can carry a collection name, query or path (`guides/telemetry-tracking.md`). The
     * renderer reports the mode `theme/resolver.ts` applied, rather than a second derivation.
     */
    setThemeContext: procedure
      .input(z.object({ theme: z.string().min(1).max(64), mode: z.enum(['light', 'dark']) }))
      .mutation(({ input }) => {
        getTelemetry().setThemeContext(input.theme, input.mode);
      })
  });
}
