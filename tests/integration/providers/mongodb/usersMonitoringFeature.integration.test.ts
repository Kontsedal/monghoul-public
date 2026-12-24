import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ADMIN_WRITE_STOPPED_TEXT } from '@sidecar/providers/mongodb/catalog/adminWrite';
import type { MongoUsersFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { STALE_PROFILE_TEXT } from '@sidecar/providers/providerUnavailable';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

const URI = 'mongodb://localhost:27025';

/**
 * Monitoring, users and Atlas as features. A fake users feature whose write waits for its signal
 * stands in where a case needs a write that is still going.
 */
describe('monitoring, users and Atlas features', () => {
  let app: TestApp;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp(`users-mon-${Math.random().toString(36).slice(2, 8)}`);
    connectionId = (await app.runtime.profileService.create({ name: 'Users', uri: URI })).profile
      .id;
  });

  afterEach(() => app.cleanup());

  const rows = (kind: string) => app.operationsModel.getAll().filter((op) => op.kind === kind);

  /** The users feature with a `dropRole` that waits until its signal aborts. */
  function waitingUsers(): { started: Promise<void>; restore: () => void } {
    const real = app.runtime.features.users as MongoUsersFeature;
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    app.runtime.features.users = Object.assign(Object.create(real), {
      dropRole: (_connection: unknown, signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) => {
          markStarted();
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    }) as MongoUsersFeature;
    return {
      started,
      restore: () => {
        app.runtime.features.users = real;
      }
    };
  }

  it('a users write registers one admin row with no Cancel, and a disconnect ends it', async () => {
    const fake = waitingUsers();
    try {
      const write = app.caller.users.dropRole({ connectionId, role: 'reporting', db: 'app' });
      await fake.started;
      expect(rows('admin').map((op) => [op.title, op.cancellable, op.connectionId])).toEqual([
        ['Drop role app.reporting', false, connectionId]
      ]);
      expect(
        (await app.caller.operations.cancelTask({ operationId: rows('admin')[0]!.id })).stopped
      ).toBe(false);
      await app.runtime.profileService.disconnect(connectionId);
      expect(((await rejection(write)) as Error).message).toBe(ADMIN_WRITE_STOPPED_TEXT);
      const logs = await activityRows(app.operationLogsModel, { connectionId });
      expect(logs.map((log) => [log.category, log.action, log.state])).toEqual([
        ['administration', 'users', 'cancelled']
      ]);
    } finally {
      fake.restore();
    }
  });

  it('a users read answers through the admin role and registers nothing', async () => {
    const users = await app.caller.users.listUsers({ connectionId, db: 'admin' });
    expect(Array.isArray(users)).toBe(true);
    expect(app.operationsModel.getAll().filter((op) => op.kind !== 'connect')).toEqual([]);
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a monitoring read that an edit of the client overtook answers the stale text (the floor)', async () => {
    const status = await app.caller.monitoring.getServerStatus({ connectionId });
    expect(status).toBeTruthy();
    // The edit's floor, as if it landed after the route read revision 1.
    app.runtime.connectionPool.raiseFloor(connectionId, 2);
    const error = await rejection(app.caller.monitoring.getServerStatus({ connectionId }));
    expect((error as Error).message).toBe(STALE_PROFILE_TEXT);
  });

  it('a profile of a provider this build does not register is refused by each feature', async () => {
    const other = seedConnection(app, { name: 'kv', uri: URI, providerId: 'test-kv' });
    const codes = [];
    for (const call of [
      () => app.caller.users.listUsers({ connectionId: other, db: 'admin' }),
      () => app.caller.monitoring.getServerStatus({ connectionId: other }),
      () => app.caller.atlas.getConfigState({ connectionId: other }),
      () => app.caller.atlas.deleteCredentials({ connectionId: other })
    ]) {
      codes.push(((await rejection(call())) as { code?: string }).code);
    }
    expect(codes).toEqual(Array.from({ length: 4 }, () => 'PRECONDITION_FAILED'));
    // A profile that does not exist is "not configured", as in v1.
    expect(await app.caller.atlas.deleteCredentials({ connectionId: 'missing' })).toEqual({
      configured: false
    });
    expect(app.runtime.adminClients.size).toBe(0);
  });

  it('a profile delete forgets every cached Atlas token', async () => {
    const atlasApi = await import('@sidecar/providers/mongodb/atlas/atlasApiClient');
    let cleared = 0;
    const real = atlasApi.clearAtlasTokenCache;
    const { spyOn } = await import('bun:test');
    const spy = spyOn(atlasApi, 'clearAtlasTokenCache').mockImplementation(() => {
      cleared++;
      real();
    });
    try {
      await app.runtime.profileService.disconnect(connectionId);
      expect(cleared).toBe(0);
      await app.runtime.profileService.delete(connectionId, 'keep');
      expect(cleared).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
