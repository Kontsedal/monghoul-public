import { defineController } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createSidebarWrites } from '@renderer/features/sidebar/sidebar.writes';
import { describe, expect, it, vi } from 'vitest';

/**
 * The sidebar's connect and Disconnect writes and the user's Disconnects (2.2.0): a Disconnect
 * that succeeded records the connection, so the palette's Refresh all open connections leaves it
 * alone, and a connect that succeeded clears the record.
 */

/** A tRPC fake: every procedure resolves, except the ones a case names. */
function fakeTrpc(answers: Record<string, () => Promise<unknown>>) {
  const at = (path: string[]): unknown =>
    new Proxy(() => {}, {
      get: (_target, key: string) => {
        if (key === 'mutate' || key === 'query') {
          const name = path.join('.');
          return vi.fn((_vars: unknown) => (answers[name] ?? (async () => ({})))());
        }
        return at([...path, key]);
      }
    });
  return at([]);
}

function writesSetup(answers: Record<string, () => Promise<unknown>> = {}) {
  const recorded = { add: vi.fn(), remove: vi.fn() };
  const def = defineController((ctx) =>
    createSidebarWrites(ctx, {
      uiStateSub: { data: { peek: () => undefined } },
      userDisconnects: recorded
    })
  );
  const c = createTestController(def, {
    deps: {
      trpc: fakeTrpc(answers),
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
    } as never,
    props: undefined as never
  });
  return { writes: c.api, recorded, dispose: () => c.dispose() };
}

describe("the sidebar's connect and Disconnect writes (2.2.0)", () => {
  it('a Disconnect that succeeded records the connection; one that failed does not', async () => {
    const ok = writesSetup();
    await ok.writes.disconnectMutation.run({ connectionId: 'pg1' });
    expect(ok.recorded.add).toHaveBeenCalledWith('pg1');
    ok.dispose();
    const failed = writesSetup({
      'providerProfiles.disconnect': async () => {
        throw new Error('gone');
      }
    });
    await failed.writes.disconnectMutation.run({ connectionId: 'pg1' }).catch(() => {});
    expect(failed.recorded.add).not.toHaveBeenCalled();
    failed.dispose();
  });

  it('a connect that succeeded clears the record', async () => {
    const h = writesSetup();
    await h.writes.connectMutation.run({ connectionId: 'pg1' } as never);
    expect(h.recorded.remove).toHaveBeenCalledWith('pg1');
    h.dispose();
  });
});
