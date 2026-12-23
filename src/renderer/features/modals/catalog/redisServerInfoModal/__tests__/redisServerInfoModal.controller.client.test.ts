import { computed, defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  deniedNote,
  redisServerInfoModalController
} from '@renderer/features/modals/catalog/redisServerInfoModal/redisServerInfoModal.controller';
import type { RedisServerInfo } from '@shared/providers/redis/redisCatalog';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Redis server info window's controller: one read on open and one on Refresh; a profile that
 * saves no password asks once, then reads again; a deleted profile says so; the note of the
 * refused sections.
 */

const INFO: RedisServerInfo = {
  providerId: 'redis',
  sections: [{ name: 'server', rows: [['redis_version', '7.4.1']], cut: false }],
  denied: [],
  failed: [],
  observedAt: 1
};

function setup(options: { read?: () => Promise<RedisServerInfo>; profiles?: unknown[] } = {}) {
  const read = vi.fn(async (_input: unknown) => (options.read ? options.read() : INFO));
  const ask = vi.fn(async (): Promise<string | null> => 'secret');
  const setSessionPassword = vi.fn(async () => true);
  const close = vi.fn();
  const deps = {
    trpc: {
      providerCatalog: { redisServerInfo: { query: read } },
      providerProfiles: {
        list: {
          query: async () =>
            options.profiles ?? [
              {
                id: 'rd1',
                providerId: 'redis',
                name: 'Sessions',
                color: null,
                sortOrder: 0,
                configRevision: 4,
                availability: 'available'
              }
            ]
        },
        setSessionPassword: { mutate: setSessionPassword }
      }
    },
    passwordPrompt: { ask },
    toast: { success: vi.fn(), error: vi.fn() },
    modals: { close }
  };
  const c = createTestController(redisServerInfoModalController, {
    deps: deps as never,
    props: { connectionId: 'rd1', connectionName: 'Sessions', modalId: 'm1' }
  });
  return { c, read, ask, setSessionPassword, close };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("the Redis server info window's controller", () => {
  it('reads once on open and again on Refresh; Close closes its modal', async () => {
    const t = setup();
    await settle();
    expect(t.read).toHaveBeenCalledTimes(1);
    expect(t.read.mock.calls[0]?.[0]).toEqual({ connectionId: 'rd1' });
    expect(t.c.api.info.peek()).toEqual(INFO);
    expect(t.c.api.problem.peek()).toBeNull();
    t.c.api.refresh();
    await settle();
    expect(t.read).toHaveBeenCalledTimes(2);
    t.c.api.close();
    expect(t.close).toHaveBeenCalledWith('m1');
    t.c.dispose();
  });

  it('a profile that saves no password asks once, then reads again', async () => {
    let first = true;
    const t = setup({
      read: async () => {
        if (first) {
          first = false;
          throw new Error('PASSWORD_REQUIRED');
        }
        return INFO;
      }
    });
    await settle();
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.setSessionPassword).toHaveBeenCalled();
    expect(t.read).toHaveBeenCalledTimes(2);
    expect(t.c.api.info.peek()).toEqual(INFO);
    t.c.dispose();
  });

  it('a password the server refuses again does not ask by itself again; Refresh asks', async () => {
    const t = setup({
      read: async () => {
        throw new Error('PASSWORD_REQUIRED');
      }
    });
    await settle();
    expect(t.ask).toHaveBeenCalledTimes(1);
    expect(t.read).toHaveBeenCalledTimes(2);
    expect(t.c.api.problem.peek()?.kind).toBe('password');
    t.c.api.refresh();
    await settle();
    expect(t.ask).toHaveBeenCalledTimes(2);
    t.c.dispose();
  });

  it("a failed read keeps the server's words; a deleted profile reads nothing", async () => {
    const failed = setup({
      read: async () => {
        throw new Error('NOPERM this user has no permissions');
      }
    });
    await settle();
    expect(failed.c.api.problem.peek()).toEqual({
      kind: 'error',
      message: 'NOPERM this user has no permissions'
    });
    expect(failed.ask).not.toHaveBeenCalled();
    failed.c.dispose();
    const gone = setup({ profiles: [] });
    await settle();
    expect(gone.read).not.toHaveBeenCalled();
    expect(gone.c.api.problem.peek()?.kind).toBe('connection');
    gone.c.dispose();
  });
});

describe('a window opened again on one root', () => {
  it('reads again on each open', async () => {
    const read = vi.fn(async (_input: unknown) => INFO);
    const deps = {
      trpc: {
        providerCatalog: { redisServerInfo: { query: read } },
        providerProfiles: {
          list: {
            query: async () => [
              {
                id: 'rd1',
                providerId: 'redis',
                name: 'Sessions',
                color: null,
                sortOrder: 0,
                configRevision: 4,
                availability: 'available'
              }
            ]
          }
        }
      },
      passwordPrompt: { ask: vi.fn() },
      toast: { success: vi.fn(), error: vi.fn() },
      modals: { close: vi.fn() }
    };
    // The root's modal child: the window opens, closes and opens again under one root.
    const host = defineController((ctx) => {
      const opened = signal(0);
      const shown = signal(false);
      const windows = ctx.collection({
        source: computed(() => (shown.value ? [{ key: `w${opened.value}` }] : [])),
        keyOf: (entry) => entry.key,
        controller: redisServerInfoModalController,
        propsOf: () => ({ connectionId: 'rd1', connectionName: 'Sessions', modalId: 'm1' })
      });
      return {
        open() {
          opened.set(opened.peek() + 1);
          shown.set(true);
        },
        close: () => shown.set(false),
        windows
      };
    });
    const root = createTestController(host, { deps: deps as never, props: undefined as never });
    root.api.open();
    await settle();
    root.api.close();
    await settle();
    root.api.open();
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    root.dispose();
  });
});

describe('deniedNote', () => {
  it('names the refused sections, says when INFO is refused whole, and says nothing otherwise', () => {
    expect(deniedNote(INFO)).toBeNull();
    expect(deniedNote({ ...INFO, denied: ['clients', 'memory'] })).toBe(
      'The connection’s user may not read: Clients, Memory.'
    );
    expect(deniedNote({ ...INFO, sections: [], denied: ['server', 'clients'] })).toBe(
      'The connection’s user may not run INFO. Ask the server’s admin to allow INFO for this user.'
    );
    // A section that failed another way means INFO ran: the refused ones are named.
    expect(
      deniedNote({
        ...INFO,
        sections: [],
        denied: ['clients'],
        failed: [{ name: 'server', error: 'x' }]
      })
    ).toBe('The connection’s user may not read: Clients.');
  });
});
