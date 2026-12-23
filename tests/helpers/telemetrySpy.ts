import { spyOn } from 'bun:test';
import { getTelemetry } from '@sidecar/telemetry';

type Properties = Record<string, unknown> | undefined;

/**
 * Records the events `getTelemetry().track` sends, and sends none. An operation's `log` step runs
 * after its log row ends, so `next` waits a short, bounded time for the event.
 */
export function spyTelemetry() {
  const tracked: Array<[string, Properties]> = [];
  const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
    tracked.push([event, properties as Properties]);
  });
  return {
    tracked,
    /** The properties of the first `event` sent; it fails after about 3 s. */
    async next(event: string): Promise<Properties> {
      for (let i = 0; i < 300; i++) {
        const found = tracked.find(([name]) => name === event);
        if (found) return found[1];
        await Bun.sleep(10);
      }
      throw new Error(`${event} was not sent`);
    },
    restore: () => spy.mockRestore()
  };
}
