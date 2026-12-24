/**
 * The panel's optimistic-toggle semantics: `local ?? server ?? default` is three states
 * pretending to be one.
 *
 * Two things this file is built to catch:
 *
 * 1. **A late server value clobbering an override.** A refetch landing after a click must not flip
 *    the checkbox back.
 * 2. **A pushed command going stale.** `onAddConnection` is the Sidebar's callback, and its
 *    identity can move while this panel is mounted; the swap case pins that the controller calls
 *    the newest one.
 *
 * Not asserted, deliberately: the `invalidate` on success. The write goes through the vanilla
 * client with a fire-and-forget `.then(() => query.invalidate())`; the refetch it triggers is a
 * bridge / integration concern, not this controller's optimistic-toggle contract.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { noConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.controller';
import { describe, expect, it, vi } from 'vitest';

function setup(server: { telemetry?: boolean } = {}) {
  // Telemetry is olas-owned: the controller `createQuery`s the query (driven by the `get*` fetcher)
  // and writes via `set*`, so `writes.telemetry` is a `mutate` fake. The other preferences are the
  // App Menu drawer's, and `appMenuDrawer.controller.client.test.ts` covers each of them.
  const writes = { telemetry: vi.fn(async (_input: { enabled: boolean }) => ({})) };
  const onAddConnection = vi.fn();

  const trpc = {
    uiState: {
      getTelemetryEnabled: { query: vi.fn(async () => server.telemetry) },
      setTelemetryEnabled: { mutate: writes.telemetry }
    }
  };

  const c = createTestController(noConnectionsController, {
    deps: { trpc } as never,
    props: undefined as never
  });

  // Nothing is bridge-pushed except the Sidebar's onAddConnection callback.
  c.api.onAddConnectionCommand.set(onAddConnection);

  return { c, writes, onAddConnection };
}

describe('noConnectionsController — the coalesced read', () => {
  it('shows the box unticked while the query is still loading', () => {
    // What a fresh install paints: the panel renders before the read resolves, and `?? false`
    // decides what the user sees.
    const { c } = setup();

    expect(c.api.telemetryEnabled.value).toBe(false);

    c.dispose();
  });

  it('keeps a local override when the server value disagrees', async () => {
    // Override-over-seed: the optimistic `local` value wins over the olas read.
    const { c } = setup({ telemetry: true });
    await c.waitForIdle();

    c.api.onToggleTelemetry();
    expect(c.api.telemetryEnabled.value).toBe(false);

    // A later settle of the same server value must not clobber the override.
    await c.waitForIdle();
    expect(c.api.telemetryEnabled.value).toBe(false);

    c.dispose();
  });

  it('toggles from the current coalesced value, not a captured seed', async () => {
    // The state that looks redundant and is not: with the server read landed (false), the first
    // toggle must flip from THAT value and the second from the override it just set — never from
    // a stale seed.
    const { c, writes } = setup({ telemetry: false });
    await c.waitForIdle();
    expect(c.api.telemetryEnabled.value).toBe(false);

    c.api.onToggleTelemetry();
    expect(c.api.telemetryEnabled.value).toBe(true);

    c.api.onToggleTelemetry();
    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(writes.telemetry).toHaveBeenLastCalledWith({ enabled: false });

    c.dispose();
  });

  it('toggles from the server value the read brought', async () => {
    // Analytics off on the server means the first click turns it *on*, which only works if the
    // toggle reads through the computed.
    const { c, writes } = setup({ telemetry: false });
    await c.waitForIdle();

    c.api.onToggleTelemetry();

    expect(c.api.telemetryEnabled.value).toBe(true);
    expect(writes.telemetry).toHaveBeenCalledWith({ enabled: true });

    c.dispose();
  });
});

describe('noConnectionsController — the consent write', () => {
  it('toggles analytics optimistically and tells the sidecar', () => {
    const { c, writes } = setup();

    c.api.onToggleTelemetry();

    expect(c.api.telemetryEnabled.value).toBe(true);
    expect(writes.telemetry).toHaveBeenCalledWith({ enabled: true });

    c.dispose();
  });

  it('toggles back off, reading the current value rather than the seed', () => {
    const { c, writes } = setup();

    c.api.onToggleTelemetry();
    c.api.onToggleTelemetry();

    expect(c.api.telemetryEnabled.value).toBe(false);
    expect(writes.telemetry).toHaveBeenNthCalledWith(1, { enabled: true });
    expect(writes.telemetry).toHaveBeenNthCalledWith(2, { enabled: false });

    c.dispose();
  });

  it('lands the optimistic value even when the sidecar write rejects', () => {
    // The write goes straight through `ctx.deps.trpc` with a `.catch()`, so the optimistic
    // `localTelemetry` value must land regardless of whether the persist succeeds.
    const { c, writes } = setup();
    writes.telemetry.mockRejectedValueOnce(new Error('sidecar down'));

    expect(() => c.api.onToggleTelemetry()).not.toThrow();
    expect(c.api.telemetryEnabled.value).toBe(true);

    c.dispose();
  });
});

describe('noConnectionsController — onAddConnection', () => {
  it('calls the callback the bridge pushed', () => {
    const { c, onAddConnection } = setup();

    c.api.onAddConnection();

    expect(onAddConnection).toHaveBeenCalledTimes(1);

    c.dispose();
  });

  it('calls the newest callback after a swap', () => {
    // The Sidebar's callback can be re-minted while this panel is mounted, and the
    // controller must not hold the first one.
    const { c, onAddConnection } = setup();
    const replacement = vi.fn();

    c.api.onAddConnectionCommand.set(replacement);
    c.api.onAddConnection();

    expect(replacement).toHaveBeenCalledTimes(1);
    expect(onAddConnection).not.toHaveBeenCalled();

    c.dispose();
  });

  it('is a no-op before the bridge pushes one in', () => {
    const { c } = setup();
    c.api.onAddConnectionCommand.set(null);

    expect(() => c.api.onAddConnection()).not.toThrow();

    c.dispose();
  });
});

describe('noConnectionsController — disposal', () => {
  it('schedules nothing, so there is nothing to leak when the panel goes away', () => {
    // This panel unmounts the moment the first connection lands. It holds ONE `createQuery`
    // subscription, and on the test root's default staleTime (0) that schedules NO timer, so
    // construction and a toggle leave nothing to leak, and dispose tears the subscription down
    // cleanly. Anything that DID schedule a timer would show up here.
    vi.useFakeTimers();
    try {
      const { c } = setup();
      expect(vi.getTimerCount()).toBe(0);

      c.api.onToggleTelemetry();
      expect(vi.getTimerCount()).toBe(0);

      expect(() => c.dispose()).not.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
