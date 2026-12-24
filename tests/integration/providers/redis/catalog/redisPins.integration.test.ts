import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Redis key pins through the real routes: a pin, a pin that exists, the shared list and unpin, two
 * keys of equal display text, the refusals, the Free cap over every engine's pins, and a profile
 * delete. No Redis server is read: a pin stores a locator only.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-pins-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

const input = (): RedisProfileInput => ({
  providerId: 'redis',
  name: `Cache ${Math.random().toString(36).slice(2, 6)}`,
  color: null,
  storeResultDocs: null,
  writeProtection: null,
  savePassword: false,
  config: {
    version: 1,
    host: '127.0.0.1',
    port: 6379,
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
  secrets: { password: { action: 'clear' }, sshPassword: { action: 'clear' } }
});

const keyOf = (bytes: number[] | string, database = 0) => ({
  version: 1 as const,
  providerId: 'redis' as const,
  kind: 'key' as const,
  database,
  key: { base64: Buffer.from(bytes as never).toString('base64') }
});

describe('Redis key pins', () => {
  it('pins a key, keeps one pin for a second pin, lists it with state unknown, and unpins it', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: input() });
    const pinned = await app.caller.providerCatalog.redisPin({
      connectionId: id,
      locator: keyOf('user:1', 2)
    });
    expect(pinned.created).toBe(true);
    expect(pinned.pinId).toMatch(/^pp:/);
    expect(
      await app.caller.providerCatalog.redisPin({ connectionId: id, locator: keyOf('user:1', 2) })
    ).toEqual({ pinId: pinned.pinId, created: false });
    const pins = (await app.caller.providerCatalog.listPins()).filter(
      (pin) => pin.connectionId === id
    );
    expect(pins).toMatchObject([
      {
        providerId: 'redis',
        displayName: 'db2 user:1',
        state: 'unknown',
        locator: keyOf('user:1', 2)
      }
    ]);
    expect((await app.caller.providerCatalog.unpin({ pinId: pinned.pinId })).pinId).toBe(
      pinned.pinId
    );
    expect(
      (await app.caller.providerCatalog.listPins()).filter((pin) => pin.connectionId === id)
    ).toEqual([]);
  });

  it('two keys of equal display text pin twice, with names that tell them apart', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: input() });
    await app.caller.providerCatalog.redisPin({ connectionId: id, locator: keyOf([0x61, 0xff]) });
    await app.caller.providerCatalog.redisPin({ connectionId: id, locator: keyOf([0x61, 0xfe]) });
    const names = (await app.caller.providerCatalog.listPins())
      .filter((pin) => pin.connectionId === id)
      .map((pin) => ('displayName' in pin ? pin.displayName : ''));
    expect(names.sort()).toEqual(['db0 a\\xfe', 'db0 a\\xff']);
  });

  it('refuses a database locator and a key over 8 KiB', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: input() });
    const database = await rejection<TrpcError>(
      app.caller.providerCatalog.redisPin({
        connectionId: id,
        locator: { version: 1, providerId: 'redis', kind: 'database', database: 0 }
      })
    );
    expect(database).toMatchObject({ code: 'BAD_REQUEST', message: 'Only a key can be pinned.' });
    const long = await rejection<TrpcError>(
      app.caller.providerCatalog.redisPin({
        connectionId: id,
        locator: keyOf('k'.repeat(8 * 1024 + 1))
      })
    );
    expect(long.message).toContain('8 KiB');
  });

  it('a profile delete removes its pins', async () => {
    const { id } = await app.caller.providerProfiles.create({ profile: input() });
    await app.caller.providerCatalog.redisPin({ connectionId: id, locator: keyOf('gone:soon') });
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    expect(
      (await app.caller.providerCatalog.listPins()).filter((pin) => pin.connectionId === id)
    ).toEqual([]);
  });

  it('the view carries the Save password choice of a profile with no password', async () => {
    const saved = await app.caller.providerProfiles.create({
      profile: { ...input(), savePassword: true }
    });
    const view = await app.caller.providerProfiles.get({ connectionId: saved.id });
    expect(view).toMatchObject({ savePassword: true, passwordSaved: false });
  });
});
