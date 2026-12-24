import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SIDEBAR_CONNECT_SCOPE, withAttemptScope } from '@sidecar/operations/attemptScope';
import { subscribe } from '@sidecar/platform/eventBus';
import { OidcStoredSignIns } from '@sidecar/providers/mongodb/auth/oidc/oidcStoredSignIns';
import { addConnection } from '@tests/helpers/app/profileRoutes';
import { isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * "Stay signed in" for MONGODB-OIDC through the app's own path, against the OIDC fixture
 * (`docker compose -f docker/docker-compose.test.yml up -d --wait mongodb-oidc mongodb-oidc-idp`).
 *
 * A "restart" disposes the first app's runtime, closes its store and builds a second app over the
 * same store file, with the same test key. A test "browser" answers `oidcSignIn:started` as a
 * person does, and counts each browser step.
 */

const PORT = TEST_PORTS.MONGODB_OIDC;
const SHORT_PORT = TEST_PORTS.MONGODB_OIDC_SHORT;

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

/** The test browser: it signs in as the user named for each connection, and counts the steps. */
class TestBrowser {
  readonly users = new Map<string, string>();
  readonly events: AtomicEvent[] = [];
  readonly done: Promise<void>[] = [];

  started(connectionId: string): number {
    return this.events.filter(
      (event) => event.type === 'oidcSignIn:started' && event.payload.connectionId === connectionId
    ).length;
  }

  handle = (event: AtomicEvent) => {
    if (event.type !== 'oidcSignIn:started' && event.type !== 'oidcSignIn:ended') return;
    this.events.push(event);
    if (event.type !== 'oidcSignIn:started') return;
    const user = this.users.get(event.payload.connectionId);
    if (user) this.done.push(this.signIn(event.payload.authorizationUrl, user).catch(() => {}));
  };

  private async signIn(url: string, username: string): Promise<void> {
    const page = await fetch(url);
    await page.text();
    // The form has no action, so it posts to its own address.
    const posted = await fetch(page.url, {
      method: 'POST',
      body: new URLSearchParams({ username, claims: '' }),
      redirect: 'manual'
    });
    const location = posted.headers.get('location');
    if (!location) throw new Error(`no redirect after the sign-in: HTTP ${posted.status}`);
    await (await fetch(location)).text();
  }
}

describe.skipIf(!SERVICE_UP)('MONGODB-OIDC "Stay signed in" across app starts', () => {
  const browser = new TestBrowser();
  let unsubscribe: () => void;
  /** Every app a case started; the last one of a case deletes the store file. */
  let apps: TestApp[] = [];

  beforeAll(() => {
    unsubscribe = subscribe((event) => browser.handle(event as AtomicEvent));
  });

  afterAll(async () => {
    unsubscribe();
    await Promise.all(browser.done);
  });

  afterEach(async () => {
    const last = apps.at(-1);
    apps = [];
    await last?.cleanup();
  });

  async function start(storePath?: string): Promise<TestApp> {
    const app = await createTestApp('oidc-stay', storePath ? { storePath } : {});
    apps.push(app);
    return app;
  }

  /** Closes the app the way a quit does, and starts a new one over the same store file. */
  async function restart(app: TestApp): Promise<TestApp> {
    app.runtime.approvalBroker.clearForTests();
    await app.runtime.dispose();
    app.sqlite.close();
    return start(app.dbPath);
  }

  async function oidcProfile(
    app: TestApp,
    port: number,
    extra: Partial<ConnectionData> = {}
  ): Promise<ConnectionData> {
    const profile = await addConnection(app, {
      name: `oidc-${crypto.randomUUID()}`,
      uri: `mongodb://localhost:${port}/?directConnection=true`,
      authMethod: 'oidc',
      oidcRedirectUri: `http://127.0.0.1:${freePort()}/redirect`,
      timeout: 10000,
      ...extra
    });
    browser.users.set(profile.id, 'alice');
    return profile;
  }

  /** The profile as the second app reads it: the same row, decoded by that app. */
  const reread = async (app: TestApp, id: string) =>
    (await app.profiles()).find((row) => row.id === id) as ConnectionData;

  /** A person clicks the connection in the sidebar. */
  const connect = (app: TestApp, connection: ConnectionData) =>
    withAttemptScope(SIDEBAR_CONNECT_SCOPE, () =>
      app.runtime.connectionPool.getOrCreate(connection)
    );

  const storedToken = async (app: TestApp, id: string) =>
    (await new OidcStoredSignIns({ db: app.db, getSecrets: app.getSecrets }).read(id))
      ?.refreshToken ?? null;

  it('connects after a restart with no browser step, and asks again after Sign Out', async () => {
    const first = await start();
    const profile = await oidcProfile(first, PORT);
    await connect(first, profile);
    await first.runtime.oidcSignIns.dispose();
    const signedIn = await storedToken(first, profile.id);
    expect(signedIn).not.toBeNull();
    expect(browser.started(profile.id)).toBe(1);

    const second = await restart(first);
    const client = await connect(second, await reread(second, profile.id));
    const status = await client.db('admin').command({ connectionStatus: 1 });
    const seed = await client.db('oidctest').collection('seed').findOne({});

    expect(status['authInfo'].authenticatedUsers[0].user).toBe('monghoul/alice');
    expect(seed).toMatchObject({ note: 'made by entrypoint.sh' });
    expect(browser.started(profile.id)).toBe(1);
    await second.runtime.oidcSignIns.dispose();
    const afterRefresh = await storedToken(second, profile.id);
    // mock-oauth2-server 6.1.5 does not rotate: a refresh answers the same refresh token, and the
    // store writes it again. The rotation case is `oidcSignInsStored.unit.test.ts`.
    expect(afterRefresh === signedIn).toBe(true);

    await second.caller.connectionTree.oidcSignOut({ connectionId: profile.id });
    expect(await storedToken(second, profile.id)).toBeNull();
    const third = await restart(second);
    await connect(third, await reread(third, profile.id));

    expect(browser.started(profile.id)).toBe(2);
  }, 60000);

  it('a token the provider revoked costs one browser step, and the new sign-in is stored', async () => {
    const first = await start();
    const profile = await oidcProfile(first, PORT);
    await connect(first, profile);
    await first.runtime.oidcSignIns.dispose();
    // The provider no longer knows the token: it answers 400 invalid_grant, as for a revoked one.
    const stored = new OidcStoredSignIns({ db: first.db, getSecrets: first.getSecrets });
    const signIn = await stored.read(profile.id);
    await stored.save(profile.id, {
      ...(signIn as NonNullable<typeof signIn>),
      refreshToken: 'revoked'
    });

    const second = await restart(first);
    const client = await connect(second, await reread(second, profile.id));
    await client.db('oidctest').collection('seed').findOne({});
    await second.runtime.oidcSignIns.dispose();

    expect(browser.started(profile.id)).toBe(2);
    const outcomes = browser.events.flatMap((event) =>
      event.type === 'oidcSignIn:ended' && event.payload.connectionId === profile.id
        ? [event.payload.outcome]
        : []
    );
    expect(outcomes).toEqual(['done', 'done']);
    const renewed = await storedToken(second, profile.id);
    expect(renewed !== null && renewed !== 'revoked').toBe(true);
  }, 60000);

  it('on the 15 second server, a background client connects after a restart by a silent refresh', async () => {
    const first = await start();
    const profile = await oidcProfile(first, SHORT_PORT);
    await connect(first, profile);

    const second = await restart(first);
    // The factory's clients (the monitor, the catalog) may not open a browser.
    const factory = second.runtime.clientFactory;
    const client = await factory.createClient(await reread(second, profile.id));
    try {
      await client.connect();
      const status = await client.db('admin').command({ connectionStatus: 1 });
      expect(status['authInfo'].authenticatedUsers[0].user).toBe('monghoul/alice');
    } finally {
      await factory.closeClient(client);
    }
    expect(browser.started(profile.id)).toBe(1);
  }, 60000);

  it('with "Stay signed in" off, nothing is on the disk and a restart asks again', async () => {
    const first = await start();
    const profile = await oidcProfile(first, PORT, { oidcStaySignedIn: false });
    await connect(first, profile);
    await first.runtime.oidcSignIns.dispose();

    const rows = first.sqlite.query("SELECT key FROM kv WHERE key LIKE 'oidc.signIn:%'").all();
    expect(rows).toEqual([]);
    const second = await restart(first);
    await connect(second, await reread(second, profile.id));

    expect(browser.started(profile.id)).toBe(2);
  }, 60000);
});
