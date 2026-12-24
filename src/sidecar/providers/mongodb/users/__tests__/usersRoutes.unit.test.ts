import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import {
  ADMIN_WRITE_PARTLY_APPLIED_TEXT,
  ADMIN_WRITE_STOPPED_TEXT
} from '@sidecar/providers/mongodb/catalog/adminWrite';
import type { MongoUsersFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { createUsersRouter } from '@sidecar/providers/mongodb/users/users';
import type { WriteProgress } from '@sidecar/providers/mongodb/users/usersService';
import { createCallerFactory } from '@sidecar/trpc';
import { recordingOwner } from '@tests/helpers/app/logRows';
import { rejection } from '@tests/helpers/rejection';

/**
 * The users routes: which signal reaches the feature, the row titles, and the text a stopped write
 * answers.
 */

const profile = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;

function setup(users: Partial<MongoUsersFeature>) {
  const operationsModel = new OperationsModel();
  const { owner, logs } = recordingOwner();
  const appRouter = createUsersRouter({
    features: { users: users as MongoUsersFeature },
    providerOf: async () => 'mongodb',
    connectionService: { getById: async () => profile },
    operationsModel,
    operationLogsModel: { owner } as never
  });
  return { appRouter, operationsModel, logs };
}

/** A users method that resolves at once and records the signal it was given. */
const recorder = (seen: AbortSignal[]) => async (_c: unknown, signal: AbortSignal) => {
  seen.push(signal);
};

describe('the users routes', () => {
  it('a read gets the request signal and a write gets its operation signal', async () => {
    const reads: AbortSignal[] = [];
    const writes: AbortSignal[] = [];
    const { appRouter, operationsModel } = setup({
      listUsers: (async (_c: unknown, signal: AbortSignal) => {
        reads.push(signal);
        return [];
      }) as never,
      setUserRoles: recorder(writes) as never
    });
    const request = new AbortController();
    const caller = createCallerFactory(appRouter)({}, { signal: request.signal });
    await caller.listUsers({ connectionId: 'p1', db: 'admin' });
    expect(reads[0]).toBe(request.signal);
    await caller.setUserRoles({ connectionId: 'p1', user: 'u', db: 'app', roles: [] });
    expect(writes).toHaveLength(1);
    expect(writes[0]).not.toBe(request.signal);
    expect(operationsModel.getAll().map((op) => op.kind)).toEqual(['admin']);
  });

  it('every users write carries a title in one format', async () => {
    const seen: AbortSignal[] = [];
    const all = recorder(seen) as never;
    const { appRouter, operationsModel, logs } = setup({
      createUser: all,
      updateUserProfile: all,
      changePassword: all,
      dropUser: all,
      setUserRoles: all,
      createRole: all,
      setRolePrivileges: all,
      setRoleInheritedRoles: all,
      dropRole: all
    });
    const caller = createCallerFactory(appRouter)({});
    const u = { connectionId: 'p1', db: 'app', user: 'u' };
    const r = { connectionId: 'p1', db: 'app', role: 'r' };
    await caller.createUser({
      connectionId: 'p1',
      db: 'app',
      username: 'u',
      password: 'secret-create',
      roles: []
    });
    await caller.updateUserProfile({ ...u });
    await caller.changePassword({ ...u, password: 'secret-change' });
    await caller.dropUser({ ...u });
    await caller.setUserRoles({ ...u, roles: [] });
    await caller.createRole({ ...r, privileges: [], roles: [] });
    await caller.setRolePrivileges({ ...r, privileges: [] });
    await caller.setRoleInheritedRoles({ ...r, roles: [] });
    await caller.dropRole({ ...r });
    expect(operationsModel.getAll().map((op) => op.title)).toEqual([
      'Create user app.u',
      'Update user app.u',
      'Set password of user app.u',
      'Drop user app.u',
      'Set roles of user app.u',
      'Create role app.r',
      'Set privileges of role app.r',
      'Set inherited roles of role app.r',
      'Drop role app.r'
    ]);
    // One log row each: an administration write from the tab, named, with no password.
    expect(logs).toHaveLength(9);
    for (const log of logs) {
      expect(log).toMatchObject({
        category: 'administration',
        action: 'users',
        source: 'tab',
        end: { state: 'success' }
      });
      expect(JSON.stringify(log)).not.toContain('secret-');
    }
    expect(logs[0]?.command).toBe('createUser(app.u)');
  });

  it('a stop after the first write command of several answers the partly-applied text', async () => {
    const waitThenStop =
      (sendFirst: boolean) =>
      (_c: unknown, signal: AbortSignal, _args: unknown, progress: WriteProgress = {}) =>
        new Promise<never>((_resolve, reject) => {
          if (sendFirst) progress.writeSent = true;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
    for (const [sendFirst, text] of [
      [true, ADMIN_WRITE_PARTLY_APPLIED_TEXT],
      [false, ADMIN_WRITE_STOPPED_TEXT]
    ] as const) {
      const { appRouter, operationsModel } = setup({
        setRolePrivileges: waitThenStop(sendFirst) as never
      });
      const caller = createCallerFactory(appRouter)({});
      const write = caller.setRolePrivileges({
        connectionId: 'p1',
        role: 'r',
        db: 'app',
        privileges: []
      });
      await Bun.sleep(5);
      operationsModel.stopProfileWork('p1', 'user');
      expect(((await rejection(write)) as Error).message).toBe(text);
    }
  });
});
