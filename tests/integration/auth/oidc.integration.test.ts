import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AtomicEvent } from '@shared/events';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import {
  OIDC_JOB_EXPIRED_TEXT,
  openWorkerClient
} from '@sidecar/dataTransfer/workers/workerClient';
import { WorkerTargets } from '@sidecar/dataTransfer/workerTargets';
import { SIDEBAR_CONNECT_SCOPE, withAttemptScope } from '@sidecar/operations/attemptScope';
import { runOuterOperation } from '@sidecar/operations/outerOperation';
import { subscribe } from '@sidecar/platform/eventBus';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import {
  type OidcSignInError,
  OidcSignInRequiredError
} from '@sidecar/providers/mongodb/auth/oidc/oidcErrors';
import { createOidcFlow } from '@sidecar/providers/mongodb/auth/oidc/oidcFlow';
import { OidcSignIns } from '@sidecar/providers/mongodb/auth/oidc/oidcSignIns';
import { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import { ConnectionPool } from '@sidecar/providers/mongodb/client/connectionPool';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import type { MongoTransferFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * MONGODB-OIDC through the app's own path: the token store with the real `openid-client` flow, the
 * query pool, the client factory and Test Connection, against the OIDC fixture
 * (`docker compose -f docker/docker-compose.test.yml up -d --wait mongodb-oidc mongodb-oidc-idp`).
 *
 * A test "browser" listens for `oidcSignIn:started` and does what a person does: it opens the
 * sign-in page, posts a user name, and follows the redirect to the app's loopback listener.
 */

const PORT = TEST_PORTS.MONGODB_OIDC;
const SHORT_PORT = TEST_PORTS.MONGODB_OIDC_SHORT;
const ADMIN_URI = `mongodb://admin:adminpass@localhost:${PORT}/?authSource=admin&directConnection=true`;

const SERVICE_UP =
  (await isServiceUp(PORT)) &&
  (await isServiceUp(SHORT_PORT)) &&
  (await isServiceUp(TEST_PORTS.OIDC_IDP));

/** A port nothing listens on, for a profile's Redirect URI. */
function freePort(): number {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

interface BrowserPlan {
  username: string;
  delayMs?: number;
  /** The person never finishes: the sign-in waits. */
  never?: boolean;
}

/** The test browser: one plan per connection ID, and every sign-in event it saw. */
class TestBrowser {
  readonly events: AtomicEvent[] = [];
  readonly plans = new Map<string, BrowserPlan>();
  readonly done: Promise<void>[] = [];

  started(connectionId: string): number {
    return this.events.filter(
      (event) => event.type === 'oidcSignIn:started' && event.payload.connectionId === connectionId
    ).length;
  }

  handle = (event: AtomicEvent) => {
    this.events.push(event);
    if (event.type !== 'oidcSignIn:started') return;
    const plan = this.plans.get(event.payload.connectionId);
    if (!plan || plan.never) return;
    this.done.push(this.signIn(event.payload.authorizationUrl, plan).catch(() => {}));
  };

  private async signIn(url: string, plan: BrowserPlan): Promise<void> {
    const page = await fetch(url);
    const html = await page.text();
    if (!html.includes('name="username"')) throw new Error('no sign-in form');
    if (plan.delayMs) await Bun.sleep(plan.delayMs);
    // The form has no action, so it posts to its own address.
    const posted = await fetch(page.url, {
      method: 'POST',
      body: new URLSearchParams({ username: plan.username, claims: '' }),
      redirect: 'manual'
    });
    const location = posted.headers.get('location');
    if (!location) throw new Error(`no redirect after the sign-in: HTTP ${posted.status}`);
    const back = await fetch(location);
    await back.text();
  }
}

describe.skipIf(!SERVICE_UP)('MONGODB-OIDC through the app', () => {
  const browser = new TestBrowser();
  const signIns = new OidcSignIns({ flow: createOidcFlow(), broadcast: browser.handle });
  const tunnels = new SSHTunnelService();
  const pool = new ConnectionPool(tunnels, null, { oidc: signIns });
  const factory = new MongoClientFactory(tunnels, signIns);
  const service = new ConnectionService({} as never, {} as never, factory, signIns);
  const admin = new MongoClient(ADMIN_URI);
  const collections: string[] = [];

  /** A profile of its own for each case, so no case reuses another's sign-in. */
  function profile(
    id: string,
    user: string,
    overrides: Partial<ConnectionData> = {}
  ): ConnectionData {
    browser.plans.set(id, { username: user });
    return {
      id,
      name: id,
      uri: `mongodb://localhost:${PORT}/?directConnection=true`,
      authMethod: 'oidc',
      oidcRedirectUri: `http://127.0.0.1:${freePort()}/redirect`,
      timeout: 10000,
      ...overrides
    };
  }

  const connect = (connection: ConnectionData) =>
    withAttemptScope(SIDEBAR_CONNECT_SCOPE, () => pool.getOrCreate(connection));

  beforeAll(async () => {
    await admin.connect();
  });

  afterAll(async () => {
    for (const name of collections)
      await admin
        .db('oidctest')
        .collection(name)
        .drop()
        .catch(() => {});
    await admin.close();
    await pool.closeAll();
    signIns.dispose();
    await Promise.all(browser.done);
  });

  it('alice connects, the server names her, and she reads and writes oidctest', async () => {
    const connection = profile('oidc-alice', 'alice');

    const client = await connect(connection);
    const status = await client.db('admin').command({ connectionStatus: 1 });
    collections.push('alice');
    const coll = client.db('oidctest').collection('alice');
    await coll.insertOne({ by: 'alice' });

    expect(status['authInfo'].authenticatedUsers).toEqual([
      { user: 'monghoul/alice', db: '$external' }
    ]);
    expect(await coll.findOne({ by: 'alice' })).toMatchObject({ by: 'alice' });
    expect(browser.started('oidc-alice')).toBe(1);
    const ended = browser.events.find((event) => event.type === 'oidcSignIn:ended');
    expect(ended?.payload).toMatchObject({ outcome: 'done', connectionId: 'oidc-alice' });
  });

  it('a second client of the profile connects with no second sign-in', async () => {
    const connection = profile('oidc-alice', 'alice');
    await connect(connection);

    // The factory's clients (monitor, catalog, admin) are not interactive.
    const second = await factory.createClient(connection);
    try {
      await second.connect();
      const status = await second.db('admin').command({ connectionStatus: 1 });
      expect(status['authInfo'].authenticatedUsers[0].user).toBe('monghoul/alice');
    } finally {
      await factory.closeClient(second);
    }
    expect(browser.started('oidc-alice')).toBe(1);
  });

  it('a username hint and a trusted server reach the driver, and the driver takes them', async () => {
    const connection = profile('oidc-hint', 'alice', { username: 'alice', oidcTrustServer: true });

    const client = await connect(connection);
    const status = await client.db('admin').command({ connectionStatus: 1 });

    expect(status['authInfo'].authenticatedUsers[0].user).toBe('monghoul/alice');
    const started = browser.events.find(
      (event) => event.type === 'oidcSignIn:started' && event.payload.connectionId === 'oidc-hint'
    ) as { payload: { authorizationUrl: string } };
    expect(new URL(started.payload.authorizationUrl).searchParams.get('login_hint')).toBe('alice');
  });

  it('bob signs in and the server refuses his reads with code 13', async () => {
    const client = await connect(profile('oidc-bob', 'bob'));

    const error = await rejection<{ code?: number }>(
      client.db('oidctest').collection('seed').findOne({})
    );

    expect(error.code).toBe(13);
  });

  it('a client that may not sign in fails with the typed error and opens no browser', async () => {
    const connection = profile('oidc-quiet', 'alice');

    const client = await factory.createClient(connection);
    const error = await rejection(client.connect()).finally(() => factory.closeClient(client));

    expect(error).toBeInstanceOf(OidcSignInRequiredError);
    expect(browser.started('oidc-quiet')).toBe(0);
  });

  it('sign-out forgets the sign-in: the next connect signs in again', async () => {
    const connection = profile('oidc-signout', 'alice');
    await connect(connection);
    await pool.close(connection.id);

    signIns.signOut(connection.id);
    await connect(connection);

    expect(browser.started('oidc-signout')).toBe(2);
  });

  it('a URI-mode profile whose URI names MONGODB-OIDC signs in', async () => {
    // The default Redirect URI is MongoDB's own port; a Compass on it would take it.
    const defaultFree = !(await isServiceUp(27097));
    const connection = profile('oidc-uri', 'alice', {
      authMethod: 'none',
      connectionMode: 'uri',
      uri: `mongodb://localhost:${PORT}/?authMechanism=MONGODB-OIDC&directConnection=true`,
      ...(defaultFree ? { oidcRedirectUri: undefined } : {})
    });

    const client = await connect(connection);
    const status = await client.db('admin').command({ connectionStatus: 1 });

    expect(status['authInfo'].authenticatedUsers[0].user).toBe('monghoul/alice');
    expect(browser.started('oidc-uri')).toBe(1);
  });

  it('Test Connection waits for a person slower than its deadline', async () => {
    const connection = profile('oidc-test', 'alice', { timeout: 1500 });
    browser.plans.set('test:op-slow', { username: 'alice', delayMs: 3000 });

    await service.testConnection(connection, undefined, undefined, {
      operationId: 'op-slow',
      saved: null
    });

    expect(browser.started('test:op-slow')).toBe(1);
    // A new profile's test signed in for itself: the token is gone after it.
    const quiet = await rejection(
      signIns.tokenFor(
        {
          profileId: 'test:op-slow',
          issuer: 'http://localhost:28090/monghoul',
          clientId: 'monghoul-test',
          username: null
        },
        { issuer: 'http://localhost:28090/monghoul', clientId: 'monghoul-test' },
        { connectionId: 'x', interactive: false, redirectUri: 'http://127.0.0.1:1/r' }
      )
    );
    expect(quiet).toBeInstanceOf(OidcSignInRequiredError);
  }, 30000);

  it('Test Connection is cancellable while it waits for the person', async () => {
    const connection = profile('oidc-cancel', 'alice', { timeout: 1500 });
    browser.plans.set('test:op-cancel', { username: 'alice', never: true });
    const controller = new AbortController();

    const testing = rejection(
      service.testConnection(connection, controller.signal, undefined, {
        operationId: 'op-cancel',
        saved: null
      })
    );
    for (let i = 0; i < 100 && browser.started('test:op-cancel') === 0; i++) await Bun.sleep(50);
    // Past the 1.5 s deadline: only the person's wait is running.
    await Bun.sleep(2000);
    controller.abort(new Error('Operation cancelled'));
    const error = await testing;

    expect(error.message).toBe('Operation cancelled');
    for (let i = 0; i < 40; i++) {
      if (
        browser.events.some(
          (e) => e.type === 'oidcSignIn:ended' && e.payload.operationId === 'op-cancel'
        )
      )
        break;
      await Bun.sleep(50);
    }
    const ended = browser.events.find(
      (event) => event.type === 'oidcSignIn:ended' && event.payload.operationId === 'op-cancel'
    );
    expect((ended as { payload: unknown } | undefined)?.payload).toMatchObject({
      outcome: 'cancelled'
    });
    const started = browser.events.find(
      (event) => event.type === 'oidcSignIn:started' && event.payload.operationId === 'op-cancel'
    );
    // The listener closed with the sign-in.
    const redirect = new URL(
      new URL(
        (started as { payload: { authorizationUrl: string } }).payload.authorizationUrl
      ).searchParams.get('redirect_uri') as string
    );
    expect(
      await fetch(redirect).then(
        () => 'answered',
        () => 'refused'
      )
    ).toBe('refused');
  }, 30000);

  it('on the 15 second server, work after the expiry goes on by a refresh, with no second sign-in', async () => {
    const connection = profile('oidc-short', 'alice', {
      uri: `mongodb://localhost:${SHORT_PORT}/?directConnection=true`
    });
    const client = await connect(connection);
    const run = crypto.randomUUID();
    const coll = client.db('oidctest').collection('app-refresh');
    await coll.insertOne({ run, step: 1 });

    try {
      await Bun.sleep(20000);
      await coll.insertOne({ run, step: 2 });

      expect(await coll.countDocuments({ run })).toBe(2);
    } finally {
      await coll.deleteMany({ run });
    }
    expect(browser.started('oidc-short')).toBe(1);
  }, 45000);

  it('a cancelled sign-in is a sentence, and the same profile can sign in after it', async () => {
    const connection = profile('oidc-retry', 'alice');
    browser.plans.set('oidc-retry', { username: 'alice', never: true });
    const attempt = rejection<OidcSignInError>(connect(connection));
    for (let i = 0; i < 100 && browser.started('oidc-retry') === 0; i++) await Bun.sleep(50);
    const started = browser.events.findLast(
      (event) => event.type === 'oidcSignIn:started' && event.payload.connectionId === 'oidc-retry'
    ) as { payload: { signInId: string } };

    expect(signIns.cancel(started.payload.signInId)).toBe(true);
    const error = await attempt;
    expect(error.message).toBe('The sign-in was cancelled. Connect again to sign in.');

    browser.plans.set('oidc-retry', { username: 'alice' });
    await connect(connection);
    expect(browser.started('oidc-retry')).toBe(2);
  }, 30000);
});

describe.skipIf(!SERVICE_UP)('MONGODB-OIDC in a background worker', () => {
  const browser = new TestBrowser();
  let app: TestApp;
  let unsubscribe: () => void;

  beforeAll(async () => {
    // The services read the worker bundle path before they open a target, as the app sets it.
    setBundlePath(resolve(process.cwd(), 'src/sidecar/index.ts'));
    app = await createTestApp('oidc-worker');
    // The runtime's store broadcasts on the event bus, as it does for the renderer.
    unsubscribe = subscribe((event) => browser.handle(event as AtomicEvent));
  });

  afterAll(async () => {
    unsubscribe();
    await app.cleanup();
    await Promise.all(browser.done);
  });

  function profile(id: string, port: number = PORT): ConnectionData {
    browser.plans.set(id, { username: 'alice' });
    return {
      id,
      name: id,
      uri: `mongodb://localhost:${port}/?directConnection=true`,
      authMethod: 'oidc',
      oidcRedirectUri: `http://127.0.0.1:${freePort()}/redirect`,
      timeout: 10000
    };
  }

  const signIn = (connection: ConnectionData) =>
    withAttemptScope(SIDEBAR_CONNECT_SCOPE, () =>
      app.runtime.connectionPool.getOrCreate(connection)
    );

  it('an export runs in a worker with the token the sidecar shipped', async () => {
    const connection = profile('oidc-export');
    await signIn(connection);
    const file = join(tmpdir(), `oidc-export-${crypto.randomUUID()}.json`);
    const feature = app.runtime.features.transfer as MongoTransferFeature;

    try {
      await runOuterOperation(
        app.operationsModel,
        { id: 'oidc-export-op', kind: 'export', title: 'Export', owner: { kind: 'user' } },
        (context) =>
          feature.exportCollection(
            connection,
            { dbName: 'oidctest', collectionName: 'seed', filePath: file, format: 'json' },
            context
          )
      );

      expect(readFileSync(file, 'utf8')).toContain('made by entrypoint.sh');
      expect(browser.started('oidc-export')).toBe(1);
    } finally {
      rmSync(file, { force: true });
    }
  }, 30000);

  it('a job with no sign-in fails with the typed error and opens no browser', async () => {
    const targets = new WorkerTargets({
      factory: app.runtime.clientFactory,
      assertCurrent: () => {},
      oidc: app.runtime.oidcSignIns
    });

    const error = await rejection(
      targets.open(profile('oidc-no-job'), new AbortController().signal)
    );

    expect(error).toBeInstanceOf(OidcSignInRequiredError);
    expect(browser.started('oidc-no-job')).toBe(0);
  });

  it('a job that outlives its token fails with a sentence that says to run it again', async () => {
    const connection = profile('oidc-job-expiry', SHORT_PORT);
    await signIn(connection);
    const targets = new WorkerTargets({
      factory: app.runtime.clientFactory,
      assertCurrent: () => {},
      oidc: app.runtime.oidcSignIns
    });
    const { target, close } = await targets.open(connection, new AbortController().signal);
    // As a worker gets it: cloned data, no function.
    const client = openWorkerClient(structuredClone(target));
    try {
      const seed = client.db('oidctest').collection('seed');
      expect(await seed.findOne({})).toMatchObject({ note: 'made by entrypoint.sh' });

      await Bun.sleep(20000);
      const error = await rejection(seed.findOne({}));

      expect(error.message).toBe(OIDC_JOB_EXPIRED_TEXT);
      expect(JSON.stringify(target)).not.toContain('OIDC_HUMAN_CALLBACK');
    } finally {
      await client.close();
      await close();
    }
  }, 45000);
});
