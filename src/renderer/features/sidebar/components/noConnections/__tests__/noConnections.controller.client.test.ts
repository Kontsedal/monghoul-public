/** `onAddConnection` is the Sidebar's callback, and the controller always calls the newest one. */
import { createTestController } from '@kontsedal/olas-core/testing';
import { noConnectionsController } from '@renderer/features/sidebar/components/noConnections/noConnections.controller';
import { describe, expect, it, vi } from 'vitest';

function setup() {
  const onAddConnection = vi.fn();
  const c = createTestController(noConnectionsController, {
    deps: {} as never,
    props: undefined as never
  });
  c.api.onAddConnectionCommand.set(onAddConnection);
  return { c, onAddConnection };
}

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
