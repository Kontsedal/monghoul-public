/**
 * The MONGODB-OIDC method in the connection modal: the pure rules of `connectionModal.oidc.ts`,
 * and what the controller does with them. The method's pick, its three settings, the
 * Redirect URI and machine sign-in rules, the "server needs trust" hint, the edit path, and the
 * browser sign-in a Test waits for (`connectionModal.signInWait.ts`).
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import type { ConnectionModalControllerProps } from '@renderer/features/modals/system/connectionModal/connectionModal.types';
import { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import {
  hostNeedsOidcTrust,
  OIDC_MACHINE_SIGN_IN_TEXT
} from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.oidc';
import { createAppEvents } from '@renderer/platform/events';
import type { OidcSignInEnded, OidcSignInStarted } from '@shared/oidcSignIn';
import type { ConnectionData } from '@shared/types';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { profileViewOf } from '@tests/helpers/client/profileView';
import { describe, expect, it, vi } from 'vitest';

const AUTHORIZE = 'https://login.example.com/authorize?client_id=app&state=s';

interface PendingTest {
  operationId: string;
  resolve: () => void;
  reject: (error: Error) => void;
}

function mount(props: Partial<ConnectionModalControllerProps> = {}) {
  const events = createAppEvents();
  const tests: PendingTest[] = [];
  const shown: { operationId: string; shown: boolean }[] = [];
  events.oidcSignInShown.on((claim) => shown.push(claim));
  const deps = {
    trpc: {
      providerProfiles: {
        list: { query: async () => [] },
        test: {
          mutate: vi.fn(
            (vars: { operationId: string }) =>
              new Promise<void>((resolve, reject) => {
                tests.push({ operationId: vars.operationId, resolve, reject });
              })
          )
        },
        create: { mutate: vi.fn(async () => ({ id: 'new' })) },
        update: { mutate: vi.fn() },
        updateDisplay: { mutate: vi.fn() },
        get: { query: vi.fn() }
      },
      operations: { cancelTask: { mutate: vi.fn(async () => ({ stopped: true })) } },
      providerCatalog: fakeCatalogRoutes(() => [])
    },
    events,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    dialog: { openFile: vi.fn() },
    opener: { openUrl: vi.fn(async (_url: string) => {}) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  };
  const c = createTestController(connectionModalController, {
    deps: deps as never,
    props: { mode: 'add', modalId: 'modal-1', ...props }
  });
  providerProfilesListQuery.setData(() => []);
  return { c, deps, events, tests, shown };
}

/** A form-mode OIDC connection to `host`. */
function oidcForm(api: ReturnType<typeof mount>['c']['api'], host = 'db.example.com') {
  api.connectionMode.set('form');
  api.host.set(host);
  api.selectAuthMethod('oidc');
}

const started = (operationId: string, over: Partial<OidcSignInStarted> = {}) => ({
  signInId: 'sign-in-1',
  connectionId: `test:${operationId}`,
  operationId,
  authorizationUrl: AUTHORIZE,
  providerHost: 'login.example.com',
  ...over
});

const ended = (
  operationId: string,
  outcome: OidcSignInEnded['outcome'],
  message: string | null
): OidcSignInEnded => ({
  signInId: 'sign-in-1',
  connectionId: `test:${operationId}`,
  operationId,
  outcome,
  message
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('hostNeedsOidcTrust', () => {
  it('trusts MongoDB Atlas and this computer, as the driver does', () => {
    for (const host of [
      'cluster0.abc12.mongodb.net',
      'a.mongodb-qa.net',
      'a.mongodb-dev.net',
      'a.mongodbgov.net',
      'shard.mongo.com',
      'localhost',
      '127.0.0.1',
      '[::1]:27017',
      'LOCALHOST:27026'
    ]) {
      expect(hostNeedsOidcTrust(host), host).toBe(false);
    }
  });

  it('needs trust for any other host, and a look-alike name', () => {
    for (const host of ['db.example.com', '10.0.0.5', 'mongodb.net.evil.example', 'mongodb.net']) {
      expect(hostNeedsOidcTrust(host), host).toBe(true);
    }
  });
});

describe('the OIDC method', () => {
  it('a user picks it, and the settings start at their defaults', () => {
    const { c } = mount();
    c.api.selectAuthMethod('oidc');
    expect(c.api.authMethod.value).toBe('oidc');
    expect(c.api.oidcRedirectUri.value).toBe('');
    expect(c.api.oidcTrustServer.value).toBe(false);
    expect(c.api.oidcStaySignedIn.value).toBe(true);
    expect(c.api.oidcRedirectUriProblem.value).toBeNull();
  });

  it('checks the Redirect URI as the person types, and an empty field is the default', () => {
    const { c } = mount();
    oidcForm(c.api);
    c.api.oidcRedirectUri.set('https://localhost:27097/redirect');
    expect(c.api.oidcRedirectUriProblem.value).toMatch(/loopback http address/);
    c.api.oidcRedirectUri.set('http://localhost:28000/cb');
    expect(c.api.oidcRedirectUriProblem.value).toBeNull();
    c.api.oidcRedirectUri.set('   ');
    expect(c.api.oidcRedirectUriProblem.value).toBeNull();
  });

  it('a wrong Redirect URI stops Test Connection and Save on the General tab', async () => {
    const { c, deps } = mount();
    oidcForm(c.api);
    c.api.oidcRedirectUri.set('http://example.com:27097/redirect');
    c.api.activeTab.set('advanced');
    await c.api.handleTestConnection();
    expect(deps.trpc.providerProfiles.test.mutate).not.toHaveBeenCalled();
    expect(c.api.errors.value.oidcRedirectUri).toMatch(/loopback http address/);
    expect(c.api.activeTab.value).toBe('general');
    expect(c.api.generalHasError.value).toBe(true);

    c.api.activeTab.set('advanced');
    await c.api.submit();
    expect(deps.trpc.providerProfiles.create.mutate).not.toHaveBeenCalled();
    expect(c.api.errors.value.oidcRedirectUri).toMatch(/loopback http address/);
    expect(c.api.activeTab.value).toBe('general');
  });

  it('nothing else is required: no username, no password, no Redirect URI', async () => {
    const { c, tests } = mount();
    oidcForm(c.api);
    void c.api.handleTestConnection();
    await flush();
    expect(tests).toHaveLength(1);
    expect(c.api.errors.value).toEqual({});
  });

  it('says a server needs trust for a host outside the list, until the person trusts it', () => {
    const { c } = mount();
    oidcForm(c.api, 'cluster0.abc12.mongodb.net');
    expect(c.api.oidcServerNeedsTrust.value).toBe(false);
    c.api.host.set('localhost');
    expect(c.api.oidcServerNeedsTrust.value).toBe(false);
    c.api.host.set('db.example.com');
    expect(c.api.oidcServerNeedsTrust.value).toBe(true);
    c.api.oidcTrustServer.set(true);
    expect(c.api.oidcServerNeedsTrust.value).toBe(false);
  });

  it('URI mode: an OIDC string shows the settings, and its hosts decide the hint', () => {
    const { c } = mount();
    c.api.uri.set('mongodb://db.example.com:27026/?authMechanism=MONGODB-OIDC');
    expect(c.api.uriUsesOidc.value).toBe(true);
    expect(c.api.oidcServerNeedsTrust.value).toBe(true);
    c.api.uri.set('mongodb+srv://cluster0.abc12.mongodb.net/?authMechanism=MONGODB-OIDC');
    expect(c.api.oidcServerNeedsTrust.value).toBe(false);
    c.api.uri.set('mongodb://db.example.com:27017');
    expect(c.api.uriUsesOidc.value).toBe(false);
    expect(c.api.oidcServerNeedsTrust.value).toBe(false);
  });

  it('a machine sign-in string says so where a URI problem shows, and stops Test', async () => {
    const { c, deps } = mount();
    c.api.uri.set(
      'mongodb://db.example.com/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:azure'
    );
    expect(c.api.uriProblem.value).toBe(OIDC_MACHINE_SIGN_IN_TEXT);
    expect(c.api.uriUsesOidc.value).toBe(false);
    await c.api.handleTestConnection();
    expect(deps.trpc.providerProfiles.test.mutate).not.toHaveBeenCalled();
    expect(c.api.errors.value.uri).toBe(OIDC_MACHINE_SIGN_IN_TEXT);
  });

  it('Individual Fields reads a machine sign-in string as the browser sign-in, and says so', () => {
    const { c, deps } = mount();
    c.api.connectionMode.set('form');
    c.api.applyParsedUri(
      'mongodb://alice@db.example.com/?authMechanism=MONGODB-OIDC&authMechanismProperties=ENVIRONMENT:gcp,TOKEN_RESOURCE:x'
    );
    expect(c.api.authMethod.value).toBe('oidc');
    expect(c.api.username.value).toBe('alice');
    expect(deps.toast.warning).toHaveBeenCalledWith(
      expect.stringContaining('Individual Fields signs in through your browser instead')
    );
    expect(c.api.buildUriFromForm()).toBe(
      'mongodb://alice@db.example.com:27017?authMechanism=MONGODB-OIDC'
    );
  });

  it('the switch to a connection string keeps OIDC: no question, and the settings stay', async () => {
    const { c, deps } = mount();
    oidcForm(c.api);
    c.api.username.set('alice');
    c.api.oidcStaySignedIn.set(false);
    await c.api.switchToUriMode();
    expect(deps.confirm.ask).not.toHaveBeenCalled();
    expect(c.api.uri.value).toBe('mongodb://alice@db.example.com:27017?authMechanism=MONGODB-OIDC');
    expect(c.api.uriUsesOidc.value).toBe(true);
    expect(c.api.oidcStaySignedIn.value).toBe(false);
  });

  it('opening a saved OIDC profile shows its values, and a method switch keeps them', () => {
    const connection = {
      id: 'conn-oidc',
      name: 'Corp',
      uri: 'mongodb://alice@db.example.com:27026/?authMechanism=MONGODB-OIDC',
      connectionMode: 'form',
      host: 'db.example.com',
      port: 27026,
      authMethod: 'oidc',
      username: 'alice',
      oidcRedirectUri: 'http://localhost:28000/cb',
      oidcTrustServer: true,
      oidcStaySignedIn: false
    } as ConnectionData;
    const { c } = mount({ mode: 'edit', profile: profileViewOf(connection) });
    expect(c.api.authMethod.value).toBe('oidc');
    expect(c.api.username.value).toBe('alice');
    expect(c.api.oidcRedirectUri.value).toBe('http://localhost:28000/cb');
    expect(c.api.oidcTrustServer.value).toBe(true);
    expect(c.api.oidcStaySignedIn.value).toBe(false);

    c.api.selectAuthMethod('scram-sha-256');
    c.api.selectAuthMethod('oidc');
    expect(c.api.oidcRedirectUri.value).toBe('http://localhost:28000/cb');
    expect(c.api.oidcTrustServer.value).toBe(true);
    expect(c.api.oidcStaySignedIn.value).toBe(false);
  });
});

describe('Test Connection with a browser sign-in', () => {
  async function startTest() {
    const fixture = mount();
    oidcForm(fixture.c.api);
    const run = fixture.c.api.handleTestConnection();
    await flush();
    const test = fixture.tests[0]!;
    return { ...fixture, run, test };
  }

  it('tells the app-wide handler that the dialog shows this sign-in, and when it stops', async () => {
    const { run, test, shown } = await startTest();
    expect(shown).toEqual([{ operationId: test.operationId, shown: true }]);
    test.resolve();
    await run;
    expect(shown.at(-1)).toEqual({ operationId: test.operationId, shown: false });
  });

  it('shows the wait for its own operation, and ignores another one', async () => {
    const { c, events, test } = await startTest();
    events.oidcSignInStarted.emit(started('another-operation'));
    expect(c.api.signInWaitingAt.value).toBeNull();
    events.oidcSignInStarted.emit(started(test.operationId));
    expect(c.api.signInWaitingAt.value).toBe('login.example.com');
    expect(c.api.isLoading.value).toBe(true);
    // The person may close the dialog while the browser waits.
    expect(c.api.dismissable.value).toBe(true);
  });

  it('a Test that runs without a sign-in keeps the dialog from closing', async () => {
    const { c } = await startTest();
    expect(c.api.isLoading.value).toBe(true);
    expect(c.api.dismissable.value).toBe(false);
  });

  it('done: the wait goes and the Test passes, with no sentence', async () => {
    const { c, events, run, test } = await startTest();
    events.oidcSignInStarted.emit(started(test.operationId));
    events.oidcSignInEnded.emit(ended(test.operationId, 'done', null));
    expect(c.api.signInWaitingAt.value).toBeNull();
    test.resolve();
    await run;
    expect(c.api.testStatus.value).toBe('success');
    expect(c.api.signInEndedMessage.value).toBeNull();
  });

  for (const [outcome, message] of [
    ['failed', 'The sign-in failed: access_denied'],
    ['timed-out', 'The sign-in took too long, so Monghoul stopped it.'],
    ['cancelled', 'The sign-in was cancelled. Connect again to sign in.']
  ] as const) {
    it(`${outcome}: the footer shows the sign-in's own sentence`, async () => {
      const { c, events, run, test } = await startTest();
      events.oidcSignInStarted.emit(started(test.operationId));
      events.oidcSignInEnded.emit(ended(test.operationId, outcome, message));
      expect(c.api.signInWaitingAt.value).toBeNull();
      test.reject(new Error(message));
      await run;
      expect(c.api.testStatus.value).toBe('error');
      expect(c.api.signInEndedMessage.value).toBe(message);
    });
  }

  it("the Test's error stands in when the ended event comes after the answer", async () => {
    const { c, events, run, test } = await startTest();
    events.oidcSignInStarted.emit(started(test.operationId));
    test.reject(new Error('The sign-in was cancelled. Connect again to sign in.'));
    await run;
    expect(c.api.signInEndedMessage.value).toBe(
      'The sign-in was cancelled. Connect again to sign in.'
    );
  });

  it('a Test with no sign-in shows no sentence of its own', async () => {
    const { c, run, test } = await startTest();
    test.reject(new Error('connect ECONNREFUSED'));
    await run;
    expect(c.api.testStatus.value).toBe('error');
    expect(c.api.signInEndedMessage.value).toBeNull();
  });

  it('Open the page again opens the same page; a page that is not a web address does not', async () => {
    const { c, deps, events, test } = await startTest();
    events.oidcSignInStarted.emit(started(test.operationId));
    c.api.openSignInPageAgain();
    await flush();
    expect(deps.opener.openUrl).toHaveBeenCalledWith(AUTHORIZE);

    events.oidcSignInStarted.emit(
      started(test.operationId, { signInId: 'sign-in-2', authorizationUrl: 'javascript:alert(1)' })
    );
    deps.opener.openUrl.mockClear();
    c.api.openSignInPageAgain();
    await flush();
    expect(deps.opener.openUrl).not.toHaveBeenCalled();
    expect(deps.toast.error).toHaveBeenCalledWith('Monghoul could not open the sign-in page.');
  });

  it('Cancel stops the Test, which ends the sign-in, and the wait goes at once', async () => {
    const { c, deps, events, test } = await startTest();
    events.oidcSignInStarted.emit(started(test.operationId));
    c.api.handleCancelRequest();
    expect(deps.trpc.operations.cancelTask.mutate).toHaveBeenCalledWith(
      { operationId: test.operationId },
      expect.anything()
    );
    expect(c.api.signInWaitingAt.value).toBeNull();
    expect(c.api.testStatus.value).toBe('idle');
  });

  it('closing the dialog during the wait cancels the Test, so the loopback port is freed', async () => {
    const { c, deps, events, test } = await startTest();
    events.oidcSignInStarted.emit(started(test.operationId));
    c.dispose();
    expect(deps.trpc.operations.cancelTask.mutate).toHaveBeenCalledWith({
      operationId: test.operationId
    });
  });

  it("Save's own Test shows the same wait", async () => {
    const { c, events, tests } = mount();
    oidcForm(c.api);
    void c.api.submit();
    await flush();
    const test = tests[0]!;
    events.oidcSignInStarted.emit(started(test.operationId));
    expect(c.api.signInWaitingAt.value).toBe('login.example.com');
    expect(c.api.dismissable.value).toBe(true);
  });
});
