import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { modalsWhileLive } from '@renderer/workspace/modals/whileLive';
import { describe, expect, it, vi } from 'vitest';

/** A member that opens a modal after it awaited something. */
const member = defineController((ctx) => {
  const modals = modalsWhileLive(ctx);
  return {
    async openAfter(wait: Promise<void>): Promise<void> {
      await wait;
      modals.openRegistry('snippets', {});
    }
  };
});

describe('modalsWhileLive', () => {
  it('opens while the controller lives, and nothing once it is disposed', async () => {
    const openRegistry = vi.fn();
    const c = createTestController(member, {
      deps: { modals: { openRegistry, close: vi.fn(), closeAll: vi.fn() } } as never,
      props: undefined
    });
    await c.api.openAfter(Promise.resolve());
    expect(openRegistry).toHaveBeenCalledTimes(1);

    let land: () => void = () => {};
    const late = c.api.openAfter(new Promise<void>((resolve) => (land = resolve)));
    // The user closed the tab while the confirm, the dialog or the read was open.
    c.dispose();
    land();
    await late;
    expect(openRegistry).toHaveBeenCalledTimes(1);
  });

  it('withdraws an open that still waits for its load when the controller is disposed', async () => {
    // The service hands back a withdraw for a window that loads on its first open.
    const withdraw = vi.fn();
    const openRegistry = vi.fn(() => withdraw);
    const c = createTestController(member, {
      deps: { modals: { openRegistry, close: vi.fn(), closeAll: vi.fn() } } as never,
      props: undefined
    });
    await c.api.openAfter(Promise.resolve());
    expect(withdraw).not.toHaveBeenCalled();

    c.dispose();
    expect(withdraw).toHaveBeenCalledTimes(1);
  });
});
