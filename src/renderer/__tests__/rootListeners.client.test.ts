/**
 * A disposed root leaves no app-event listener. Every controller subscribes the bus through
 * `ctx.on`, whose subscription ends with the controller; a listener that outlived its root would
 * act on a window that is gone.
 */
import { createAppEvents } from '@renderer/platform/events';
import { createAppRoot } from '@renderer/root';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import { describe, expect, it } from 'vitest';

/** The app's events, counting the listeners that are subscribed now. */
function countingEvents() {
  const events = createAppEvents();
  let live = 0;
  for (const emitter of Object.values(events) as { on: (fn: never) => () => void }[]) {
    const on = emitter.on.bind(emitter);
    emitter.on = (fn: never) => {
      live++;
      const off = on(fn);
      let done = false;
      return () => {
        if (!done) {
          done = true;
          live--;
        }
        off();
      };
    };
  }
  return { events, live: () => live };
}

describe('a disposed root and the app events', () => {
  it('ends every listener its controllers subscribed', async () => {
    const counted = countingEvents();
    const trpc = createFakeTrpc();
    const root = createAppRoot({
      ...createFakeDeps().deps,
      trpc: trpc.client,
      events: counted.events
    });
    root.api.ensureServerPush();
    root.api.ensureSidebar();
    root.api.ensureCommandPalette();
    root.api.ensureMcpActivity();
    for (let i = 0; i < 8; i++) await Promise.resolve();
    expect(counted.live()).toBeGreaterThan(5);

    root.dispose();

    expect(counted.live()).toBe(0);
  });
});
