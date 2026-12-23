import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A key browser tab's first action: `redisTabs.open` says it to every window
 * (`redisBrowser:intent`), so a tab in a detached window reads a pin's key there. A pin's Open
 * reads its key, a new tab scans once, and an open tab shown again does nothing. No Redis server is
 * read: a profile and a tab need none.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-intent-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function redisProfile(): Promise<string> {
  const profile: RedisProfileInput = {
    providerId: 'redis',
    name: 'sessions',
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: false,
    config: {
      version: 1,
      host: '127.0.0.1',
      port: 1,
      database: 0,
      username: '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
  };
  return (await app.caller.providerProfiles.create({ profile })).id;
}

describe('redisTabs.open says the tab first action', () => {
  it('a new tab scans, a shown tab does nothing, and a pin reads its key after the tab push', async () => {
    const connectionId = await redisProfile();
    const events: { type: string; payload?: unknown }[] = [];
    const stop = subscribe((event) => {
      events.push(event as { type: string; payload?: unknown });
    });
    try {
      const fresh = await app.caller.redisTabs.open({ connectionId, database: 2 });
      expect(fresh.existed).toBe(false);
      const intents = () => events.filter((event) => event.type === 'redisBrowser:intent');
      expect(intents().map((event) => event.payload)).toEqual([
        { tabId: fresh.tab.id, intent: { kind: 'scan' }, windowId: null }
      ]);
      expect(fresh.windowId).toBeNull();
      // The intent comes after the push that adds the tab, so its window holds the tab.
      const added = events.findIndex((event) => event.type !== 'redisBrowser:intent');
      const intentAt = events.findIndex((event) => event.type === 'redisBrowser:intent');
      expect(added).toBeGreaterThanOrEqual(0);
      expect(added).toBeLessThan(intentAt);

      await app.caller.redisTabs.open({ connectionId, database: 2 });
      expect(intents()).toHaveLength(1);

      const pin = await app.caller.redisTabs.open({ connectionId, database: 2, key: 'YQ==' });
      expect(pin.tab.id).toBe(fresh.tab.id);
      expect(intents().at(-1)?.payload).toEqual({
        tabId: fresh.tab.id,
        intent: { kind: 'goTo', key: 'YQ==' },
        windowId: null
      });
    } finally {
      stop();
    }
  });

  it('names the window that holds the tab from the workspace rows, after a detach and a reattach', async () => {
    const connectionId = await redisProfile();
    const { tab } = await app.caller.redisTabs.open({ connectionId, database: 0 });
    const detached = await app.caller.window.detachTab({ tabId: tab.id });
    const events: { type: string; payload?: unknown }[] = [];
    const stop = subscribe((event) => {
      events.push(event as { type: string; payload?: unknown });
    });
    try {
      const pin = await app.caller.redisTabs.open({ connectionId, database: 0, key: 'YQ==' });
      expect(pin.windowId).toBe(detached.id);
      await app.caller.window.reattachTab({ tabId: tab.id });
      const back = await app.caller.redisTabs.open({ connectionId, database: 0, key: 'Yg==' });
      expect(back.windowId).toBeNull();
      const named = events
        .filter((event) => event.type === 'redisBrowser:intent')
        .map((event) => (event.payload as { windowId: string | null }).windowId);
      expect(named).toEqual([detached.id, null]);
    } finally {
      stop();
    }
  });

  it('refuses a key that is not base64', async () => {
    const connectionId = await redisProfile();
    const refused = await rejection(
      app.caller.redisTabs.open({ connectionId, database: 0, key: 'not base64!' })
    );
    expect((refused as { code?: string }).code).toBe('BAD_REQUEST');
  });
});
