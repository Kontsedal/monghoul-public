import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SSHConfig } from '@shared/connectionTypes';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { openWorkerClient } from '@sidecar/dataTransfer/workers/workerClient';
import { WorkerTargets } from '@sidecar/dataTransfer/workerTargets';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import { runOuterOperation } from '@sidecar/operations/outerOperation';
import { HostKeyUntrustedError } from '@sidecar/platform/sshHostKey';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import type { MongoTransferFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import {
  clearSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';
import { STALE_PROFILE_TEXT } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { type SshTestServer, startSshTestServer } from '@tests/helpers/servers/sshTestServer';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * The worker target against real servers. A target is cloned as a worker gets it and opened with
 * the worker's own function.
 */
const LDAP_UP = await isServiceUp(TEST_PORTS.MONGODB_LDAP);
const SCRAM_UP = await isServiceUp(TEST_PORTS.MONGODB_SCRAM);
const PLAIN = `mongodb://127.0.0.1:${TEST_PORTS.MONGODB_PLAIN}`;

let app: TestApp;
// The services read the worker bundle path before they open a target, as the app sets it at start.
beforeAll(() => setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts')));
beforeEach(async () => {
  app = await createTestApp(`worker-target-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

/** Runs one transfer under a real outer operation, as a route starts it. */
function underOperation<T>(
  id: string,
  run: (feature: MongoTransferFeature, context: FeatureContext) => Promise<T>
): Promise<T> {
  const feature = app.runtime.features.transfer as MongoTransferFeature;
  return runOuterOperation(
    app.operationsModel,
    { id, kind: 'export', title: 'Transfer', owner: { kind: 'user' } },
    (context) => run(feature, context)
  );
}

/** The users a target's client is signed in as, through the worker's own open. */
async function signedInAs(connection: ConnectionData): Promise<unknown> {
  const targets = new WorkerTargets({
    factory: app.runtime.clientFactory,
    assertCurrent: () => {}
  });
  const { target, close } = await targets.open(connection, new AbortController().signal);
  const client = openWorkerClient(structuredClone(target));
  try {
    await client.connect();
    const status = await client.db('admin').command({ connectionStatus: 1 });
    return status['authInfo']?.authenticatedUsers;
  } finally {
    await client.close();
    await close();
  }
}

describe('the target signs the worker in', () => {
  it.skipIf(!LDAP_UP)('with LDAP, which the v1 URI-only worker could not use', async () => {
    const users = await signedInAs({
      id: 'ldap',
      name: 'LDAP',
      databases: [],
      uri: `mongodb://localhost:${TEST_PORTS.MONGODB_LDAP}`,
      authMethod: 'ldap',
      ldapUsername: 'testuser',
      password: 'testpass',
      authSource: '$external'
    } as ConnectionData);
    expect(users).toEqual([{ user: 'testuser', db: '$external' }]);
  });

  it.skipIf(!SCRAM_UP)('with a password typed only for this session', async () => {
    setSessionPassword('scram-session', 'testpass');
    try {
      const users = await signedInAs({
        id: 'scram-session',
        name: 'SCRAM',
        databases: [],
        uri: `mongodb://testuser@localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`,
        savePassword: false
      } as ConnectionData);
      expect(users).toEqual([{ user: 'testuser', db: 'admin' }]);
    } finally {
      clearSessionPassword('scram-session');
    }
  });
});

describe('a job opens its target under its stop', () => {
  let silent: Server;
  let silentPort = 0;
  const sockets: Socket[] = [];
  let connected: () => void = () => {};

  beforeAll(async () => {
    silent = createServer((socket) => {
      sockets.push(socket);
      connected();
    });
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
    silentPort = (silent.address() as { port: number }).port;
  });
  afterAll(() => {
    for (const socket of sockets) socket.destroy();
    silent.close();
  });

  it('a Cancel during an SSH handshake that never answers ends the job cancelled', async () => {
    const reached = new Promise<void>((done) => {
      connected = done;
    });
    const connection = {
      id: 'ssh-silent',
      name: 'Silent',
      databases: [],
      uri: PLAIN,
      sshConfig: {
        enabled: true,
        host: '127.0.0.1',
        port: silentPort,
        username: 'u',
        authMethod: 'password',
        password: 'pw'
      }
    } as ConnectionData;
    const job = rejection(
      underOperation('op-silent', (f, c) =>
        f.exportCollection(
          connection,
          {
            dbName: 'db',
            collectionName: 'c',
            filePath: join(tmpdir(), 'never-written.json'),
            format: 'json'
          },
          c
        )
      )
    );
    await reached;
    const started = Date.now();
    app.operationsModel.stop('op-silent');
    expect(((await job) as Error).message).toBe('Operation cancelled');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('a job that read the profile before an edit is refused before any worker', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'Plain', uri: PLAIN });
    const read = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    app.runtime.connectionPool.raiseFloor(profile.id, (read.configRevision ?? 0) + 1);
    const error = await rejection(
      underOperation('op-stale', (f, c) =>
        f.generate(
          read,
          { dbName: 'db', collectionName: 'c', count: 1, documentConfig: { fields: [] } },
          c
        )
      )
    );
    expect((error as Error).message).toBe(STALE_PROFILE_TEXT);
  });
});

describe('every worker role verifies the SSH host key', () => {
  let server: SshTestServer;
  beforeAll(async () => {
    server = await startSshTestServer();
  });
  afterAll(() => server.close());

  it('export, import, generate and both ends of a copy refuse an untrusted key before any worker', async () => {
    const ssh: SSHConfig = {
      enabled: true,
      host: '127.0.0.1',
      port: server.port,
      username: 'u',
      authMethod: 'password',
      password: 'pw'
    };
    const { profile } = await app.runtime.profileService.create({
      name: 'Behind SSH',
      uri: 'mongodb://127.0.0.1:27017',
      sshConfig: ssh
    } as never);
    const tunnelled = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    const plain = { id: 'plain', name: 'Plain', databases: [], uri: PLAIN } as ConnectionData;
    const file = join(tmpdir(), 'never-written.json');
    server.resetCount();
    const roles: [string, () => Promise<unknown>][] = [
      [
        'export',
        () =>
          underOperation('o1', (f, c) =>
            f.exportCollection(
              tunnelled,
              { dbName: 'd', collectionName: 'c', filePath: file, format: 'json' },
              c
            )
          )
      ],
      [
        'import',
        () =>
          underOperation('o2', (f, c) =>
            f.importCollection(
              tunnelled,
              { dbName: 'd', collectionName: 'c', filePath: file, format: 'json' },
              c
            )
          )
      ],
      [
        'generate',
        () =>
          underOperation('o3', (f, c) =>
            f.generate(
              tunnelled,
              { dbName: 'd', collectionName: 'c', count: 1, documentConfig: { fields: [] } },
              c
            )
          )
      ],
      [
        'copy source',
        () =>
          underOperation('o4', (f, c) =>
            f.copyCollection(
              tunnelled,
              plain,
              {
                sourceDbName: 'd',
                sourceCollectionName: 'c',
                targetDbName: 'd',
                targetCollectionName: 'c'
              },
              c
            )
          )
      ],
      [
        'copy target',
        () =>
          underOperation('o5', (f, c) =>
            f.copyCollection(
              plain,
              tunnelled,
              {
                sourceDbName: 'd',
                sourceCollectionName: 'c',
                targetDbName: 'd',
                targetCollectionName: 'c'
              },
              c
            )
          )
      ]
    ];
    const refused: string[] = [];
    for (const [role, start] of roles) {
      const error = await rejection(start());
      const cause = (error as { cause?: unknown }).cause;
      if (error instanceof HostKeyUntrustedError || cause instanceof HostKeyUntrustedError) {
        refused.push(role);
      }
    }
    expect(refused).toEqual(roles.map(([role]) => role));
    expect(server.authAttempts()).toBe(0);
  });

  it('a job through a trusted tunnel closes the tunnel when its worker fails', async () => {
    const { profile } = await app.runtime.profileService.create({
      name: 'Trusted SSH',
      uri: 'mongodb://127.0.0.1:27017',
      timeout: 1000,
      sshConfig: {
        enabled: true,
        host: '127.0.0.1',
        port: server.port,
        username: 'u',
        authMethod: 'password',
        password: 'pw'
      }
    } as never);
    await app.runtime.profileService.trustHostKey(profile.id, {
      host: '127.0.0.1',
      port: server.port,
      ...server.hostKey
    });
    const tunnelled = (await app.runtime.connectionService.getById(profile.id)) as ConnectionData;
    const file = join(tmpdir(), 'never-written.json');
    const tunnels = (
      app.runtime.sshTunnelManager as unknown as { activeTunnels: Map<string, unknown> }
    ).activeTunnels;
    // The test server forwards nothing, so a worker cannot reach MongoDB behind it, and the
    // profile's one-second timeout, which reaches the worker now, ends each job.
    const jobs: [string, () => Promise<unknown>][] = [
      [
        'export',
        () =>
          underOperation('t1', (f, c) =>
            f.exportCollection(
              tunnelled,
              { dbName: 'd', collectionName: 'c', filePath: file, format: 'json' },
              c
            )
          )
      ],
      [
        'import',
        () =>
          underOperation('t2', (f, c) =>
            f.importCollection(
              tunnelled,
              { dbName: 'd', collectionName: 'c', filePath: file, format: 'json' },
              c
            )
          )
      ],
      [
        'generate',
        () =>
          underOperation('t3', (f, c) =>
            f.generate(
              tunnelled,
              { dbName: 'd', collectionName: 'c', count: 1, documentConfig: { fields: [] } },
              c
            )
          )
      ]
    ];
    const left: [string, number][] = [];
    for (const [name, start] of jobs) {
      await rejection(start());
      left.push([name, tunnels.size]);
    }
    expect(left).toEqual(jobs.map(([name]) => [name, 0]));
  }, 40_000);
});

describe.skipIf(!SCRAM_UP)('a copy between two servers', () => {
  const SCRAM = `mongodb://testuser:testpass@localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`;
  const DB = 'worker_target_copy';

  async function drop() {
    for (const uri of [PLAIN, SCRAM]) {
      const client = new MongoClient(uri);
      await client.db(DB).dropDatabase();
      await client.close();
    }
  }
  beforeAll(drop);
  afterAll(drop);

  it('reads the source server and writes the target server', async () => {
    const seed = new MongoClient(PLAIN);
    await seed
      .db(DB)
      .collection('from')
      .insertMany([{ n: 1 }, { n: 2 }, { n: 3 }]);
    await seed.close();
    const source = { id: 'src', name: 'Plain', databases: [], uri: PLAIN } as ConnectionData;
    const target = {
      id: 'tgt',
      name: 'SCRAM',
      databases: [],
      uri: `mongodb://localhost:${TEST_PORTS.MONGODB_SCRAM}/?authSource=admin`,
      authMethod: 'username-password',
      username: 'testuser',
      password: 'testpass',
      authSource: 'admin'
    } as ConnectionData;
    const result = await underOperation('op-copy', (f, c) =>
      f.copyCollection(
        source,
        target,
        {
          sourceDbName: DB,
          sourceCollectionName: 'from',
          targetDbName: DB,
          targetCollectionName: 'to'
        },
        c
      )
    );
    expect(result.documentCount).toBe(3);
    const counts: number[] = [];
    for (const uri of [SCRAM, PLAIN]) {
      const client = new MongoClient(uri);
      counts.push(await client.db(DB).collection('to').countDocuments());
      await client.close();
    }
    expect(counts).toEqual([3, 0]);
  }, 40_000);
});
