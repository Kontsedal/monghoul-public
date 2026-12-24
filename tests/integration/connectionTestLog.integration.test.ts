import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:net';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import { addConnection, testConnection } from '@tests/helpers/app/profileRoutes';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The log row of a MongoDB Test Connection on the test servers: one `connection.test` row per test,
 * with its connect step, the stage of a refused login and of a closed port, a Cancel, and no URI,
 * host, port, user or password in the row. Needs `mongodb-plain` (27025) and `mongodb-scram`
 * (27018).
 */

const PLAIN = TEST_PORTS.MONGODB_PLAIN;
const SCRAM = TEST_PORTS.MONGODB_SCRAM;
const up = (await isServiceUp(PLAIN)) && (await isServiceUp(SCRAM));

let app: TestApp;
const servers: Server[] = [];
beforeEach(async () => {
  app = await createTestApp(`mongo-test-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  app.cleanup();
});

/** No credential and no endpoint of the test servers in the row's stored text. */
function expectNoSecret(text: string, ...more: string[]): void {
  for (const secret of ['testuser', 'not-the-pass-xyz', 'localhost', '127.0.0.1', ...more]) {
    expect(text).not.toContain(secret);
  }
}

describe.skipIf(!up)('the log row of a MongoDB test', () => {
  it('a good unsaved test: success with one connect step, no profile', async () => {
    await testConnection(app.caller, { name: 'Plain', uri: `mongodb://localhost:${PLAIN}` });
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      providerId: 'mongodb',
      action: 'test',
      state: 'success',
      connectionId: null,
      origin: 'user',
      source: 'connection-form',
      targetSnapshot: { kind: 'unsaved-test', providerId: 'mongodb', label: 'Plain' }
    });
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
    expectNoSecret(row?.text ?? '', String(PLAIN));
  });

  it('a wrong password is the auth stage; a closed port is the tcp stage the driver saw', async () => {
    await rejection(
      testConnection(app.caller, {
        name: 'Scram',
        uri: `mongodb://testuser:not-the-pass-xyz@localhost:${SCRAM}/?authSource=admin`,
        timeout: 5000
      })
    );
    await rejection(
      testConnection(app.caller, { name: 'Closed', uri: 'mongodb://127.0.0.1:1', timeout: 2000 })
    );
    const [closed, refused] = await connectionRows(app.caller);
    expect(refused).toMatchObject({
      state: 'error',
      error: { phase: 'auth', code: 'AUTH_FAILED' }
    });
    expect(refused?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    // The driver retries a refused port until the test's own deadline. The deadline keeps the
    // error the driver saw, so the row names its stage: the port refused.
    expect(closed?.error).toMatchObject({ phase: 'tcp', code: 'CONNECTION_REFUSED' });
    expect(closed?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    expectNoSecret(refused?.text ?? '', String(SCRAM));
    expectNoSecret(closed?.text ?? '');
  });

  // A name that does not resolve and a TLS refusal on a real server name the stage the error
  // shows, and the row holds no step the code did not see: no DNS, no TLS step.
  it('a name that does not resolve is the resolving stage, with no DNS step', async () => {
    await rejection(
      testConnection(app.caller, {
        name: 'Nowhere',
        uri: 'mongodb://monghoul-rlq.invalid:27017/?serverSelectionTimeoutMS=3000',
        timeout: 5000
      })
    );
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({ state: 'error', error: { phase: 'resolving' } });
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    expectNoSecret(row?.text ?? '', 'monghoul-rlq.invalid');
  });

  it('TLS against the plain server is the tls stage, with no TLS step', async () => {
    await rejection(
      testConnection(app.caller, {
        name: 'Plain over TLS',
        uri: `mongodb://localhost:${PLAIN}/?tls=true&serverSelectionTimeoutMS=3000`,
        timeout: 5000
      })
    );
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({ state: 'error', error: { phase: 'tls' } });
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'error' }]);
    expectNoSecret(row?.text ?? '', String(PLAIN));
  });

  it('a saved test names its profile', async () => {
    const created = await addConnection(app, {
      name: 'Saved',
      uri: `mongodb://localhost:${PLAIN}`
    });
    await testConnection(
      app.caller,
      { name: 'Saved', uri: `mongodb://localhost:${PLAIN}` },
      created.id
    );
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({
      connectionId: created.id,
      state: 'success',
      targetSnapshot: { kind: 'saved', profileId: created.id, label: 'Saved' }
    });
  });

  it('a Cancel of a test that waits on a silent server ends the row cancelled', async () => {
    const silent = createServer((socket) => socket.on('error', () => undefined));
    servers.push(silent);
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
    const { port } = silent.address() as { port: number };
    const operationId = crypto.randomUUID();
    const running = rejection(
      testConnection(app.caller, {
        name: 'Silent',
        uri: `mongodb://127.0.0.1:${port}/?serverSelectionTimeoutMS=20000`,
        timeout: 20_000,
        operationId
      })
    );
    await Bun.sleep(300);
    await app.caller.operations.cancelTask({ operationId });
    await running;
    const [row] = await connectionRows(app.caller);
    expect(row).toMatchObject({ operationId: `test:${operationId}`, state: 'cancelled' });
    expect(row?.error).toBeUndefined();
    expect(row?.steps).toEqual([{ phase: 'connect', outcome: 'cancelled' }]);
  });
});
