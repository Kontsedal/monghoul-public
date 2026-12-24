/**
 * Reach the typed event bus from a component or hook. `on()` returns its unsubscribe:
 *
 *     const events = useAppEvents();
 *     useEffect(() => events.sidebarToggle.on(handler), [events, handler]);
 *
 * In a controller use `ctx.on(ctx.deps.events.x, handler)`, bound to the controller's lifetime.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import type { AppEvents } from '@renderer/platform/events';

export function useAppEvents(): AppEvents {
  return useRoot<AppApi>().events;
}
