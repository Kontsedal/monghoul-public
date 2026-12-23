import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createUserDisconnects } from '@renderer/features/sidebar/sidebar.userDisconnects';
import { describe, expect, it } from 'vitest';

/**
 * The connections the user disconnected in this window (2.2.0): the Disconnect that succeeded
 * adds one, and a connect that succeeded or a status that turns `online` after it removes it, so
 * the palette's Refresh all open connections never connects again what the user disconnected.
 */

function setup(initial: Record<string, string> = {}) {
  const statuses = signal<Record<string, string>>(initial);
  const def = defineController((ctx) => createUserDisconnects(ctx, statuses));
  const c = createTestController(def, { deps: {} as never, props: undefined as never });
  return { disconnects: c.api, statuses, dispose: () => c.dispose() };
}

describe('the user disconnects (2.2.0)', () => {
  it('a Disconnect stays until the connection is online again', () => {
    const h = setup({ pg1: 'offline' });
    h.disconnects.add('pg1');
    expect(h.disconnects.has('pg1')).toBe(true);
    h.statuses.set({ pg1: 'offline', pg2: 'online' });
    expect(h.disconnects.has('pg1')).toBe(true);
    h.statuses.set({ pg1: 'online' });
    expect(h.disconnects.has('pg1')).toBe(false);
    h.dispose();
  });

  it('an online status from before the Disconnect does not clear it: only one after offline', () => {
    // The Disconnect answers before its status change arrives.
    const h = setup({ pg1: 'online' });
    h.disconnects.add('pg1');
    h.statuses.set({ pg1: 'online', pg2: 'offline' });
    expect(h.disconnects.has('pg1')).toBe(true);
    h.statuses.set({ pg1: 'offline' });
    expect(h.disconnects.has('pg1')).toBe(true);
    h.statuses.set({ pg1: 'online' });
    expect(h.disconnects.has('pg1')).toBe(false);
    h.dispose();
  });

  it('a connect that succeeded clears it', () => {
    const h = setup();
    h.disconnects.add('pg1');
    h.disconnects.remove('pg1');
    expect(h.disconnects.has('pg1')).toBe(false);
    h.dispose();
  });
});
