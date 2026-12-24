/**
 * The connection modal: 53 form fields, the URI ⇄ fields conversion in both directions, the file
 * pickers, and a submit that tests the connection for real before it saves anything.
 *
 *  - **P**: the modal itself, opened through `deps.modals.openRegistry` (`modalCatalog.ts`).
 *  - **T**: the form: validation, the URI parser and builder, the section-active computeds.
 *  - **S**: `handleTestConnection` and `submit` against the real `mongodb-plain`, and a row
 *    that really appears in the sidecar's tree afterwards.
 *  - **E**: a connection to a port nothing listens on, which is a real failure and needs no
 *    fault injection.
 *  - **C**: `dialog.nextOpenFile` for the three certificate / key pickers, and its cancel.
 *
 * ## The URI layer and what a save STORES
 *
 * Two things a reader should know before adding a case:
 *
 *  1. **An edit does not test first.** The pre-flight `testConnection` belongs to add mode
 *     alone, which is also what makes edit mode the only way to save a configuration this
 *     runner cannot connect with.
 *  2. **Cancel does not cancel**: the request finishes and its result is dropped. The two gauge
 *     cases are about which of two overlapping attempts owns the pending flag.
 *
 * Two cases guard past defects: switching back to "Connection String" asks before it discards an
 * enterprise credential, and a per-connection schema override can be cleared ("turning every
 * switch back off"; `.wiki/pitfalls/drizzle-set-omits-undefined.md`).
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and
 * `bun run test:client:integration`.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import {
  DEFAULT_TIMEOUT_MS,
  parseMongoUri
} from '@renderer/features/modals/system/connectionModal/connectionModal.helpers';
import type { connectionModalController } from '@renderer/features/modals/system/connectionModal/mongodb/connectionModal.controller';
import {
  cachedNames,
  refreshCollections,
  refreshDatabases
} from '@tests/clientIntegration/catalogReads';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor,
  waitForServer
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openConnectionForm,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { addConnection, editConnection, profileView } from '@tests/clientIntegration/profileRoutes';
import { serverErrorResponse } from '@tests/clientIntegration/testTrpcClient';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/** The controller exports no api alias, so name one here rather than casting to `any`. */
type ConnectionModalApi = CtrlApi<typeof connectionModalController>;

let harness: IntegrationHarness;
/** The modal under test, reopened per case so no field leaks between them. */
let modal: ConnectionModalApi;

const open = async (): Promise<ConnectionModalApi> =>
  await openConnectionForm<ConnectionModalApi, 'add-connection'>(harness, 'add-connection', {
    mode: 'add'
  });

beforeAll(async () => {
  await installModalCatalog();
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 90_000);

afterEach(async () => {
  // Closing disposes the member (the stack top is republished), which is also how the app
  // resets this form — there is no reset command. `closeAll`, not `close(id)`: the edit-mode
  // cases below open a different registry id, and popping only one leaves an entry underneath
  // that every later "the modal closed" wait would then watch (slice 23's lesson).
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'modal disposed' });
  harness.fakes.toasts.length = 0;
  harness.faults.observed.length = 0;
  harness.faults.clear();
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

describe('the form, before anything reaches the server', () => {
  it('opens in add mode with the defaults the view renders', async () => {
    modal = await open();

    expect(modal.mode).toBe('add');
    // The form opens in URI mode with a seeded localhost URI — there is no "empty form"
    // state, which is why every validation case below has to clear something first.
    expect(modal.connectionMode.value).toBe('uri');
    expect(modal.uri.value.startsWith('mongodb://')).toBe(true);
    expect(modal.host.value).toBe('localhost');
    expect(modal.activeTab.value).toBe('general');
    expect(modal.testStatus.value).toBe('idle');
    expect(modal.errors.value).toEqual({});
    // The two section gauges start closed, which is what collapses their panels.
    expect(modal.securityActive.value).toBe(false);
    expect(modal.advancedActive.value).toBe(false);
    expect(modal.generalHasError.value).toBe(false);
    // It reads the existing rows for the duplicate-name check, off the same query the
    // sidebar uses.
    expect(Array.isArray(modal.existingConnections.value)).toBe(true);
  });

  it('refuses to submit with the URI cleared, without asking the server anything', async () => {
    modal = await open();
    modal.uri.set('');

    await modal.submit();

    // `validate()` returned false, so nothing was tested and nothing was created — the
    // `observed` list is the proof that the guard ran before the wire.
    expect(Object.keys(modal.errors.value).length).toBeGreaterThan(0);
    expect(modal.testStatus.value).toBe('idle');
    expect(harness.faults.observed.some((o) => o.path.startsWith('connectionTree.'))).toBe(false);
  });

  it('validates a URI in both of its failing shapes', async () => {
    modal = await open();
    // Already URI mode; clear the seeded value to reach the required branch.
    modal.uri.set('');

    await modal.handleTestConnection();
    expect(modal.errors.value.uri).toBe('Connection URI is required');
    expect(modal.generalHasError.value).toBe(true);

    // Present but not a Mongo URI — the scheme check, which is separate from the parser.
    modal.uri.set('http://localhost:27017');
    await modal.handleTestConnection();
    expect(modal.errors.value.uri).toBe('URI must start with mongodb:// or mongodb+srv://');
    expect(modal.testStatus.value).toBe('idle');

    // `submit` re-tests both shapes through `validate()`, which is a SECOND copy of this logic
    // (deliberately, per the controller's own note) — so driving one does not drive the other.
    const before = wireCalls('providerProfiles.test');
    await modal.submit();
    expect(modal.errors.value.uri).toBe('URI must start with mongodb:// or mongodb+srv://');
    expect(wireCalls('providerProfiles.test')).toBe(before);
  });

  it('validates a missing host in form mode', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('');

    await modal.handleTestConnection();

    expect(modal.errors.value.host).toBe('Host is required');
    expect(modal.generalHasError.value).toBe(true);

    // The same asymmetry as the URI pair: `validate()` has its own copy of the host check, and
    // it also pushes the user back to the tab the error is on.
    modal.activeTab.set('advanced');
    const before = wireCalls('providerProfiles.test');
    await modal.submit();
    expect(modal.errors.value.host).toBe('Host is required');
    expect(modal.activeTab.value).toBe('general');
    expect(wireCalls('providerProfiles.test')).toBe(before);
  });

  it('parses a full URI into the form, then rebuilds one that parses back', async () => {
    modal = await open();
    modal.connectionMode.set('uri');
    const uri =
      'mongodb://alice:s3cret@db.example.com:27099/shop?authSource=admin&retryWrites=false';
    modal.uri.set(uri);

    // The command takes the pasted string — the view hands it what is in the input, and a
    // URI the parser rejects leaves every field untouched.
    modal.applyParsedUri(uri);

    expect(modal.host.value).toBe('db.example.com');
    expect(modal.port.value).toBe(27099);
    expect(modal.username.value).toBe('alice');
    expect(modal.defaultDatabase.value).toBe('shop');
    expect(modal.authSource.value).toBe('admin');
    expect(modal.srvMode.value).toBe(false);

    // The reverse direction: what the view calls when the user switches back to
    // "Connection String". It must round-trip through the parser it came from.
    const rebuilt = modal.buildUriFromForm();
    const reparsed = parseMongoUri(rebuilt);
    expect(reparsed?.host).toBe('db.example.com');
    expect(reparsed?.port).toBe(27099);
    expect(reparsed?.username).toBe('alice');
    expect(reparsed?.defaultDatabase).toBe('shop');
  });

  it('parses an SRV URI, which carries no port', async () => {
    modal = await open();
    modal.connectionMode.set('uri');
    const uri = 'mongodb+srv://cluster0.mongodb.net/analytics';
    modal.uri.set(uri);

    modal.applyParsedUri(uri);

    // The `mongodb+srv://` arm: SRV mode on, and the port left alone because an SRV URI
    // must not carry one.
    expect(modal.srvMode.value).toBe(true);
    expect(modal.host.value).toBe('cluster0.mongodb.net');
    expect(modal.defaultDatabase.value).toBe('analytics');
  });

  it('turns the two section gauges on through the fields that own them', async () => {
    modal = await open();

    modal.sshEnabled.set(true);
    expect(modal.securityActive.value).toBe(true);
    modal.sshEnabled.set(false);
    modal.sslEnabled.set(true);
    expect(modal.securityActive.value).toBe(true);

    // The advanced gauge lights for any non-default value on its tab, a 60s timeout included.
    // Three of its fields, each set and put back, so each one is seen to light it alone.
    expect(modal.advancedActive.value).toBe(false);
    modal.timeoutMs.set(60_000);
    expect(modal.advancedActive.value).toBe(true);
    modal.timeoutMs.set(DEFAULT_TIMEOUT_MS);
    expect(modal.advancedActive.value).toBe(false);
    modal.connectionType.set('replica-set');
    expect(modal.advancedActive.value).toBe(true);
    modal.connectionType.set('direct');
    expect(modal.advancedActive.value).toBe(false);
    modal.writeProtectionEnabled.set(true);
    expect(modal.advancedActive.value).toBe(true);
  });

  it('carries the write-protection lists and their autocomplete', async () => {
    modal = await open();

    modal.writeProtectionEnabled.set(true);
    modal.protectedDatabases.set(['admin', 'config']);
    modal.protectedCollections.set(['shop.orders']);

    expect(modal.protectedDatabases.value).toEqual(['admin', 'config']);
    expect(modal.protectedCollections.value).toEqual(['shop.orders']);
    // The autocomplete lists exclude what is already protected, so an entry cannot be added
    // twice from the picker.
    expect(modal.protectedDbAutocompleteOptions.value).not.toContain('admin');
    expect(Array.isArray(modal.protectedCollAutocompleteOptions.value)).toBe(true);
  });
});

describe('the file pickers', () => {
  it('takes a path from the dialog and leaves the field alone when cancelled', async () => {
    modal = await open();

    harness.fakes.dialog.nextOpenFile = '/certs/client.pem';
    await modal.browseX509Certificate();
    expect(modal.x509CertificatePath.value).toBe('/certs/client.pem');

    // The cancel branch: `openFile` resolving `null` must not blank a path already chosen.
    harness.fakes.dialog.nextOpenFile = null;
    await modal.browseX509Certificate();
    expect(modal.x509CertificatePath.value).toBe('/certs/client.pem');

    // The other two pickers are the same shape over different fields.
    harness.fakes.dialog.nextOpenFile = '/certs/ca.pem';
    await modal.browseCACertificate();
    expect(modal.caCertificatePath.value).toBe('/certs/ca.pem');

    harness.fakes.dialog.nextOpenFile = '/keys/id_rsa';
    await modal.browseSSHPrivateKey();
    expect(modal.sshPrivateKeyPath.value).toBe('/keys/id_rsa');
  });
});

describe('the server round trips', () => {
  it('tests a real connection and reports success', async () => {
    modal = await open();
    modal.uri.set(MONGO_URI);

    await modal.handleTestConnection();

    expect(modal.testStatus.value).toBe('success');
    expect(modal.errors.value).toEqual({});
  });

  it('reports a real failure when nothing is listening', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('127.0.0.1');
    // A port with no mongod behind it: a genuine connection failure, so this needs no
    // injected fault. The sidecar's own timeout is what bounds it.
    modal.port.set(27999);
    modal.timeoutMs.set(2000);

    await modal.handleTestConnection();

    await waitFor(() => modal.testStatus.value === 'error', { label: 'test failure' });
    expect(harness.fakes.toasts.at(-1)?.level).toBe('error');
  });

  it('adds a connection the sidebar can see, and closes itself', async () => {
    modal = await open();
    modal.name.set('swept-connection');
    modal.uri.set(MONGO_URI);

    await modal.submit();

    // `submit` in add mode TESTS first and refuses to save if that fails, so a success here
    // is two real round trips, not one.
    await waitFor(() => harness.fakes.modals.closed.includes('add-connection'), {
      label: 'the modal closes itself'
    });
    expect(modal.testStatus.value).toBe('success');
    expect(harness.fakes.toasts.some((t) => t.level === 'success')).toBe(true);

    // And the row is really there — read through the app's own accessor, since
    // `addConnection` broadcasts nothing.
    await harness.root.api.refetchConnections();
    await waitFor(
      () =>
        harness.root.api.connections.peek()?.some((c) => c.name === 'swept-connection') === true,
      { label: 'the connection in the tree' }
    );
  });
});

// Slice 30's second pass: the URI conversion arm by arm, what a save actually
// STORES, and the pending-gauge bookkeeping behind Cancel.

/** How many times `path` crossed the wire in THIS case (`observed` is cleared per case). */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

describe('the URI parser, arm by arm', () => {
  /** Parse into the form and hand back the fields the parser writes. */
  const parseInto = (uri: string) => {
    modal.applyParsedUri(uri);
    return {
      host: modal.host.value,
      port: modal.port.value,
      srv: modal.srvMode.value,
      username: modal.username.value,
      password: modal.password.value,
      db: modal.defaultDatabase.value,
      authSource: modal.authSource.value,
      authMethod: modal.authMethod.value,
      ssl: modal.sslEnabled.value,
      allowInvalid: modal.allowInvalidCertificates.value,
      type: modal.connectionType.value,
      replicaSet: modal.replicaSetName.value,
      readPreference: modal.readPreference.value
    };
  };

  it('maps every auth mechanism it recognises, and falls back on the ones it does not', async () => {
    modal = await open();

    // The named mechanisms, each mapping to the form's own vocabulary.
    expect(parseInto('mongodb://h:1/?authMechanism=SCRAM-SHA-1').authMethod).toBe('scram-sha-1');
    expect(parseInto('mongodb://h:1/?authMechanism=SCRAM-SHA-256').authMethod).toBe(
      'scram-sha-256'
    );
    expect(parseInto('mongodb://h:1/?authMechanism=MONGODB-X509').authMethod).toBe('x509');
    expect(parseInto('mongodb://h:1/?authMechanism=PLAIN').authMethod).toBe('ldap');
    expect(parseInto('mongodb://h:1/?authMechanism=GSSAPI').authMethod).toBe('kerberos');
    expect(parseInto('mongodb://h:1/?authMechanism=MONGODB-AWS').authMethod).toBe('aws-iam');

    // No mechanism but a username is username-password; neither is 'none'. An unknown
    // mechanism falls through the same chain — the username decides, not the string.
    expect(parseInto('mongodb://bob@h:1/').authMethod).toBe('username-password');
    expect(parseInto('mongodb://h:1/').authMethod).toBe('none');
    // MONGODB-OIDC is a method of its own; its username is the hint, not a database user.
    expect(parseInto('mongodb://h:1/?authMechanism=MONGODB-OIDC').authMethod).toBe('oidc');
    expect(parseInto('mongodb://bob@h:1/?authMechanism=MONGODB-OIDC').authMethod).toBe('oidc');
    expect(parseInto('mongodb://h:1/?authMechanism=UNKNOWN').authMethod).toBe('none');
  });

  it('fills in what the URI leaves out, and ignores a value it does not know', async () => {
    modal = await open();

    // With a username and no explicit source, authSource is what the driver uses: the database
    // in the path, else 'admin' (9b9157d6). An 'admin' default rewrote `…/shop` into
    // `?authSource=admin` on the way back out, and the user in `shop` could not log in…
    expect(parseInto('mongodb://bob:pw@h:1/shop').authSource).toBe('shop');
    expect(parseInto('mongodb://bob:pw@h:1/').authSource).toBe('admin');
    // …and to nothing at all when there is no username, which is what keeps an
    // unauthenticated URI from growing an `authSource=admin` on the way back out.
    expect(parseInto('mongodb://h:1/shop').authSource).toBe('');
    // An explicit one wins over both.
    expect(parseInto('mongodb://bob@h:1/shop?authSource=shop').authSource).toBe('shop');

    // A replicaSet param is what makes it a replica set; without one it is direct.
    const rs = parseInto('mongodb://h:1/?replicaSet=rs0&readPreference=secondaryPreferred');
    expect(rs.type).toBe('replica-set');
    expect(rs.replicaSet).toBe('rs0');
    expect(rs.readPreference).toBe('secondaryPreferred');
    const direct = parseInto('mongodb://h:1/');
    expect(direct.type).toBe('direct');
    expect(direct.replicaSet).toBe('');
    // A read preference the driver would refuse is dropped rather than carried into the form.
    expect(parseInto('mongodb://h:1/?readPreference=whatever').readPreference).toBe('primary');

    // TLS has two spellings for the switch and two for the "trust anything" flag, and the
    // parser accepts all four combinations.
    expect(parseInto('mongodb://h:1/?tls=true').ssl).toBe(true);
    expect(parseInto('mongodb://h:1/?ssl=true').ssl).toBe(true);
    expect(parseInto('mongodb://h:1/?ssl=true&tlsAllowInvalidCertificates=true').allowInvalid).toBe(
      true
    );
    expect(parseInto('mongodb://h:1/?tls=true&sslAllowInvalidCertificates=true').allowInvalid).toBe(
      true
    );
    expect(parseInto('mongodb://h:1/?tls=false').ssl).toBe(false);

    // Credentials are percent-decoded on the way in — a password with a `@` in it is the
    // reason the encode/decode pair exists at all.
    const encoded = parseInto('mongodb://b%40b:p%40ss%2Fword@h:1/');
    expect(encoded.username).toBe('b@b');
    expect(encoded.password).toBe('p@ss/word');

    // A non-SRV URI with no port gets Mongo's default rather than whatever the form held —
    // the other arm of the same ternary the SRV case below drives.
    expect(parseInto('mongodb://h/shop').port).toBe(27017);
  });

  it('leaves the form untouched when the string is not a Mongo URI', async () => {
    modal = await open();
    modal.applyParsedUri('mongodb://kept.example.com:27100/keep');
    expect(modal.host.value).toBe('kept.example.com');

    // Every rejected shape: a different scheme, a bare host, and two the URL parser itself
    // throws on. Each returns `null`, and `applyParsedUri` writes nothing — so the fields
    // from the good parse above are still there.
    for (const bad of ['postgres://h:5432/db', 'h:27017', 'mongodb://', 'mongodb+srv://']) {
      modal.applyParsedUri(bad);
      expect(modal.host.value).toBe('kept.example.com');
      expect(modal.port.value).toBe(27100);
      expect(modal.defaultDatabase.value).toBe('keep');
    }
  });

  it('an SRV URI has no port to read, so the parser supplies one', async () => {
    modal = await open();
    // Move the port off the default first, so the assertion below cannot pass by accident.
    modal.port.set(27100);
    const srv = parseInto('mongodb+srv://cluster0.example.net/shop?authSource=admin');
    expect(srv.srv).toBe(true);
    expect(srv.host).toBe('cluster0.example.net');
    expect(srv.port).toBe(27017);
  });
});

describe('the URI builder', () => {
  it('writes the params each form shape owns, and nothing else', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('db.example.com');
    modal.port.set(27100);
    modal.defaultDatabase.set('shop');

    // No auth: host, port and database, and not a single query parameter.
    modal.authMethod.set('none');
    expect(modal.buildUriFromForm()).toBe('mongodb://db.example.com:27100/shop');

    // A username with no password, which is a real shape (an external mechanism the driver
    // completes) and the reason the password half is its own `if`.
    modal.authMethod.set('username-password');
    modal.username.set('bob');
    modal.password.set('');
    modal.authSource.set('admin');
    expect(modal.buildUriFromForm()).toBe(
      'mongodb://bob@db.example.com:27100/shop?authSource=admin'
    );

    // With a password, and both halves percent-encoded — the other side of the parser's decode.
    modal.username.set('b@b');
    modal.password.set('p@ss/word');
    expect(modal.buildUriFromForm()).toContain('b%40b:p%40ss%2Fword@db.example.com:27100');

    // SCRAM names its mechanism explicitly; plain username-password does not, so the driver
    // can negotiate.
    modal.username.set('bob');
    modal.password.set('pw');
    modal.authMethod.set('scram-sha-1');
    expect(modal.buildUriFromForm()).toContain('authMechanism=SCRAM-SHA-1');
    modal.authMethod.set('scram-sha-256');
    expect(modal.buildUriFromForm()).toContain('authMechanism=SCRAM-SHA-256');
    modal.authMethod.set('username-password');
    expect(modal.buildUriFromForm()).not.toContain('authMechanism');

    // The replica set is written only when it is named — the type alone is not enough…
    modal.connectionType.set('replica-set');
    modal.replicaSetName.set('');
    expect(modal.buildUriFromForm()).not.toContain('replicaSet');
    modal.replicaSetName.set('rs0');
    expect(modal.buildUriFromForm()).toContain('replicaSet=rs0');

    // …and TLS nests its "trust anything" flag inside the switch, so the flag alone writes
    // nothing.
    modal.sslEnabled.set(false);
    modal.allowInvalidCertificates.set(true);
    expect(modal.buildUriFromForm()).not.toContain('tlsAllowInvalidCertificates');
    modal.sslEnabled.set(true);
    const withTls = modal.buildUriFromForm();
    expect(withTls).toContain('ssl=true');
    expect(withTls).toContain('tlsAllowInvalidCertificates=true');
    // …while TLS with certificate validation left ON writes the switch alone.
    modal.allowInvalidCertificates.set(false);
    const strictTls = modal.buildUriFromForm();
    expect(strictTls).toContain('ssl=true');
    expect(strictTls).not.toContain('tlsAllowInvalidCertificates');

    // An SRV form writes no port at all, because an SRV URI may not carry one — the rest of
    // the string (credentials, params) is unchanged by the switch.
    modal.srvMode.set(true);
    const srv = modal.buildUriFromForm();
    expect(srv.startsWith('mongodb+srv://')).toBe(true);
    expect(srv).toContain('@db.example.com/shop');
    expect(srv).not.toContain(':27100');
  });

  it('carries params the form has no field for straight through a round trip', async () => {
    modal = await open();
    modal.connectionMode.set('uri');
    // `retryWrites`, `w` and `appName` have no form field. They survive because the parser
    // collects everything it does not recognise into `extraParams`, which the builder appends.
    const original =
      'mongodb://bob:pw@db.example.com:27100/shop?authSource=admin&retryWrites=false&w=majority&appName=monghoul';
    modal.applyParsedUri(original);
    modal.connectionMode.set('form');

    const rebuilt = modal.buildUriFromForm();
    expect(rebuilt).toContain('retryWrites=false');
    expect(rebuilt).toContain('w=majority');
    expect(rebuilt).toContain('appName=monghoul');
    // And it parses back to the same connection, which is the property that matters.
    expect(parseMongoUri(rebuilt)).toMatchObject({
      host: 'db.example.com',
      port: 27100,
      username: 'bob',
      password: 'pw',
      defaultDatabase: 'shop',
      authSource: 'admin'
    });
  });

  it('drops every enterprise credential when the form is turned back into a URI', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('db.example.com');
    modal.port.set(27100);
    modal.defaultDatabase.set('');

    // A connection string genuinely cannot describe these: `buildUriFromForm` writes a
    // mechanism only for the two SCRAM methods and embeds credentials only for those plus
    // username-password, and `buildConnectionData` then forces `authMethod: 'none'` in URI
    // mode. That much is unchanged — what changed is that the switch ASKS before doing it
    // (see below), instead of silently handing back a URI that looks complete.
    for (const method of ['x509', 'ldap', 'kerberos', 'aws-iam'] as const) {
      modal.authMethod.set(method);
      modal.username.set('bob');
      modal.password.set('pw');
      modal.x509CertificatePath.set('/certs/client.pem');
      modal.ldapUsername.set('ldap-bob');
      modal.awsAccessKeyId.set('AKIA');
      const built = modal.buildUriFromForm();
      expect(built).toBe('mongodb://db.example.com:27100');
      expect(built).not.toContain('authMechanism');
      expect(built).not.toContain('bob');
    }
  });

  /**
   * The switch stays available (refusing it outright would block anyone who wants to paste a
   * URI), but it asks first, and declining leaves the form exactly as it was.
   */
  it('asks before turning an enterprise form into a URI, and honours a no', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('db.example.com');
    modal.authMethod.set('x509');
    modal.x509CertificatePath.set('/certs/client.pem');

    harness.fakes.confirm.answer = false;
    await modal.switchToUriMode();

    expect(harness.fakes.confirm.asked.at(-1)?.message).toContain('X.509');
    expect(modal.connectionMode.peek()).toBe('form');
    expect(modal.x509CertificatePath.peek()).toBe('/certs/client.pem');

    harness.fakes.confirm.answer = true;
    await modal.switchToUriMode();

    expect(modal.connectionMode.peek()).toBe('uri');
    expect(modal.uri.peek()).toBe('mongodb://db.example.com:27017');
  });

  it('switches with no question when the URI can carry the credentials', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('db.example.com');
    modal.authMethod.set('scram-sha-256');
    modal.username.set('alice');
    modal.password.set('pw');
    const askedBefore = harness.fakes.confirm.asked.length;

    await modal.switchToUriMode();

    expect(harness.fakes.confirm.asked).toHaveLength(askedBefore);
    expect(modal.connectionMode.peek()).toBe('uri');
    expect(modal.uri.peek()).toContain('authMechanism=SCRAM-SHA-256');
  });
});

describe('editing an existing connection', () => {
  /** The row as the tree holds it — re-read per case, since each edit changes it. */
  let editableId: string;
  /** A non-system database for the autocomplete lists to have something to offer. */
  let fixture: SeededCollection;

  const rowNow = () => harness.root.api.connections.peek()?.find((c) => c.id === editableId) as any;

  /**
   * The cache as it has to look before any case reads an autocomplete list: the suggestions read
   * the edited connection's cached rows.
   */
  const cacheSynced = async () => {
    const databases = await cachedNames(harness.trpc, editableId);
    const admin = await cachedNames(harness.trpc, editableId, 'admin');
    return admin.length > 0 && databases.includes(fixture.dbName);
  };

  /**
   * `synced`: wait for the tree too. Only the first case can: it moves the row to another endpoint,
   * and from then on the row shows no tree of the old server.
   */
  const openEdit = async ({ synced = true } = {}): Promise<ConnectionModalApi> => {
    await harness.root.api.refetchConnections();
    // `refetchConnections()` resolves on the root's own subscription; the row this hands to the
    // modal as its FROZEN `connection` prop arrives with the notification behind it.
    await waitFor(() => rowNow() !== undefined, { label: 'the editable row' });
    if (synced) await waitForServer(cacheSynced, { label: 'the synced cache' });
    // The editor opens with the safe view, as the sidebar's Edit reads it.
    const profile = await harness.trpc.providerProfiles.get.query({ connectionId: editableId });
    if (profile.availability !== 'available' || profile.providerId !== 'mongodb')
      throw new Error('the row is MongoDB');
    const edit = await openConnectionForm<ConnectionModalApi, 'edit-connection'>(
      harness,
      'edit-connection',
      { mode: 'edit', profile }
    );
    // The suggestions arrive with the modal's own read of the cached rows. An empty list is
    // indistinguishable from one that is still loading, so a synced open waits for it (the way
    // this file failed on CI and never here, 2026-08-19).
    if (synced) {
      await waitFor(() => edit.collectionAutocompleteOptions.value.length > 0, {
        label: 'the suggestions'
      });
    }
    return edit;
  };

  beforeAll(async () => {
    // A database of this suite's own, because the autocomplete assertions below need at least one
    // NON-system database on the row: `dbAutocompleteOptions` is every synced database minus the
    // ones already in `filteredDatabases`, and `addConnection` seeds that filter with `admin`,
    // `config` and `local`. It passed here for the wrong reason — the shared `mongodb-plain`
    // container is full of other suites' leftovers — and read `0` on a clean CI container
    // (2026-08-19).
    fixture = await seedDatabase('connmodal', { orders: [{ n: 1 }] });

    const created = await addConnection(harness.trpc, {
      name: 'editable-connection',
      uri: MONGO_URI
    });
    editableId = created.id;
    // Listed databases AND one database's collections, because the four autocomplete lists read
    // the connection's cached rows: with none they answer `[]` and cannot be told from lists
    // that are simply empty.
    await harness.trpc.connectionTree.connect.mutate({ connectionId: editableId });
    await refreshDatabases(harness.trpc, editableId);
    await refreshCollections(harness.trpc, editableId, 'admin');
    await waitForServer(cacheSynced, { label: 'the listing landing in the cache' });
  }, 60_000);

  it('saves without testing first, and every field survives the round trip', async () => {
    const edit = await openEdit();
    expect(edit.mode).toBe('edit');
    // A connection created with no schema override reports NEITHER, and `undefined` rather than
    // `null` (`connectionsRepository.ts`, `overrideOrNull`).
    expect(rowNow().autoSchemaAnalysis).toBeUndefined();
    expect(rowNow().schemaSampleSize).toBeUndefined();
    expect(edit.autoSchemaAnalysis.value).toBe('default');
    expect(edit.schemaSampleSize.value).toBe('default');
    // Seeded from the row rather than from the add-mode defaults — including the three system
    // databases, which are on the row because `addConnection` put them there, not because this
    // form is generous with a new connection.
    expect(edit.uri.value).toBe(MONGO_URI);
    expect(edit.filteredDatabases.value).toEqual(rowNow().filteredDatabases ?? []);
    expect(edit.filteredDatabases.value).toContain('admin');
    // The autocomplete lists read the cached rows, so the listing above is what fills them —
    // minus whatever the list being edited already holds, which is why the three system
    // databases are absent from THIS one and present in the protected-databases twin.
    const dbOptions = edit.dbAutocompleteOptions.value.map((option) => option.value);
    expect(dbOptions.length).toBeGreaterThan(0);
    expect(dbOptions).not.toContain('admin');
    const protectedOptions = edit.protectedDbAutocompleteOptions.value.map((o) => o.value);
    expect(protectedOptions).toContain('admin');
    // Each option carries its collection count, which is what the picker shows beside the name.
    expect(edit.protectedDbAutocompleteOptions.value[0]?.description).toMatch(/collections$/);
    // The collection twin flattens every database's collections — `admin` is the one this
    // fixture synced, so its `system.version` is what proves the list is the tree's and not `[]`.
    const collOptions = edit.collectionAutocompleteOptions.value.map((option) => option.value);
    expect(collOptions.length).toBeGreaterThan(0);
    expect(collOptions.some((name) => name.startsWith('system.'))).toBe(true);
    expect(edit.protectedCollAutocompleteOptions.value.length).toBe(collOptions.length);

    edit.connectionMode.set('form');
    edit.host.set('127.0.0.1');
    edit.port.set(27025);
    edit.authMethod.set('scram-sha-256');
    edit.username.set('bob');
    edit.password.set('pw');
    edit.authSource.set('admin');
    edit.color.set('#ff8800');
    edit.timeoutMs.set(15_000);
    edit.resultCap.set(250);
    edit.autoExplain.set(false);
    // On by default: the non-default is off.
    edit.autoRunOnOpen.set(false);
    edit.autoSchemaAnalysis.set('off');
    edit.schemaSampleSize.set(100);
    edit.connectionType.set('replica-set');
    edit.replicaSetName.set('rs0');
    edit.readPreference.set('nearest');
    edit.writeProtectionEnabled.set(true);
    edit.protectedDatabases.set(['admin']);
    edit.protectedCollections.set(['orders']);
    edit.sshEnabled.set(true);
    edit.sshHost.set('bastion.example.com');
    edit.sshUsername.set('ops');
    edit.sshAuthMethod.set('privateKey');
    edit.sshPrivateKeyPath.set('/keys/id_rsa');
    edit.sshPassword.set('never-stored');
    edit.sslEnabled.set(true);
    edit.allowInvalidCertificates.set(true);
    edit.caCertificatePath.set('/certs/ca.pem');
    edit.dbFilterMode.set('allow');
    edit.filteredDatabases.set(['admin']);
    edit.collectionFilterMode.set('allow');
    edit.filteredCollections.set(['orders']);

    const tests = wireCalls('providerProfiles.test');
    await edit.submit();
    // **An edit does not test first.** That pre-flight belongs to add mode alone, which is why
    // an unreachable server can still be re-configured.
    expect(wireCalls('providerProfiles.test')).toBe(tests);
    expect(wireCalls('providerProfiles.update')).toBe(1);
    await waitFor(() => harness.fakes.modals.closed.includes('edit-connection'), {
      label: 'the modal closes itself'
    });

    // Everything is on the row, as the sidecar stores it…
    await harness.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => rowNow()?.replicaSetName === 'rs0', {
      label: 'the edited row lands in the projection'
    });
    expect(rowNow()).toMatchObject({
      name: 'editable-connection',
      color: '#ff8800',
      timeout: 15_000,
      connectionMode: 'form',
      host: '127.0.0.1',
      port: 27025,
      authMethod: 'scram-sha-256',
      username: 'bob',
      authSource: 'admin',
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'nearest',
      resultCap: 250,
      autoExplain: false,
      autoRunOnOpen: false,
      autoSchemaAnalysis: 'off',
      schemaSampleSize: 100,
      writeProtection: {
        enabled: true,
        protectedDatabases: ['admin'],
        protectedCollections: ['orders']
      },
      sslConfig: {
        enabled: true,
        allowInvalidCertificates: true,
        caCertificatePath: '/certs/ca.pem'
      }
    });
    // The SSH block carries only the half its auth method uses — the typed password is left
    // behind rather than stored beside the key.
    expect(rowNow().sshConfig).toMatchObject({
      enabled: true,
      host: 'bastion.example.com',
      username: 'ops',
      authMethod: 'privateKey',
      privateKeyPath: '/keys/id_rsa'
    });
    expect(rowNow().sshConfig.password).toBeUndefined();
    // …and the URI is the one the form built, with the params the fields imply. The sidecar
    // takes the password out of the URI before it stores it (57258ea5, 1.12.0), so the stored
    // URI names the user alone.
    expect(rowNow().uri).toContain('mongodb://bob@127.0.0.1:27025');
    expect(rowNow().uri).not.toContain(':pw@');
    expect(rowNow().uri).toContain('authMechanism=SCRAM-SHA-256');
    expect(rowNow().uri).toContain('replicaSet=rs0');
    expect(rowNow().uri).toContain('ssl=true');
  }, 60_000);

  it('turning every switch back off returns the row to its defaults', async () => {
    // Reopened on the row the previous case wrote — which is the other half of the round trip:
    // what was stored is what the form now shows.
    const edit = await openEdit({ synced: false });
    // That case moved the row to another endpoint, so the tree it synced from the old server is
    // hidden until the new one is listed.
    expect(await cachedNames(harness.trpc, editableId)).toEqual([]);
    expect(edit.connectionMode.value).toBe('form');
    expect(edit.authMethod.value).toBe('scram-sha-256');
    expect(edit.timeoutMs.value).toBe(15_000);
    expect(edit.autoExplain.value).toBe(false);
    expect(edit.autoRunOnOpen.value).toBe(false);
    expect(edit.autoSchemaAnalysis.value).toBe('off');
    expect(edit.schemaSampleSize.value).toBe(100);
    expect(edit.writeProtectionEnabled.value).toBe(true);
    expect(edit.protectedDatabases.value).toEqual(['admin']);
    expect(edit.sshEnabled.value).toBe(true);
    expect(edit.sshAuthMethod.value).toBe('privateKey');
    expect(edit.sslEnabled.value).toBe(true);
    expect(edit.dbFilterMode.value).toBe('allow');
    // The autocomplete now excludes what is already filtered, which is what stops a name being
    // added twice from the picker.
    expect(edit.dbAutocompleteOptions.value.map((option) => option.value)).not.toContain('admin');

    // Every "off" here is expressed as an ABSENT field in the payload (`autoExplain ? undefined
    // false` and friends), so this is the case that proves the repository replaces rather than
    // merges — otherwise none of these could ever be turned back off. **Two of them could not**:
    // `autoSchemaAnalysis` and `schemaSampleSize` reached the column as `undefined`, which
    // Drizzle omits from the statement, so a "Default" that had once been 'off' stayed 'off' for
    // good and that connection's tabs never analysed a schema again. Fixed with this case
    // (`connectionsRepository.ts` → `overrideOrNull`); this is its regression test.
    edit.color.set('');
    edit.resultCap.set(undefined);
    edit.autoExplain.set(true);
    edit.autoRunOnOpen.set(true);
    edit.autoSchemaAnalysis.set('default');
    edit.schemaSampleSize.set('default');
    edit.connectionType.set('direct');
    edit.writeProtectionEnabled.set(false);
    edit.sshEnabled.set(false);
    edit.sslEnabled.set(false);
    edit.authMethod.set('none');
    edit.dbFilterMode.set('ignore');
    edit.filteredDatabases.set([]);

    await edit.submit();
    await waitFor(() => harness.fakes.modals.closed.includes('edit-connection'), {
      label: 'the modal closes itself'
    });
    await harness.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => rowNow()?.color == null, {
      label: 'the cleared fields land in the projection'
    });

    const row = rowNow();
    expect(row.color ?? undefined).toBeUndefined();
    expect(row.resultCap ?? undefined).toBeUndefined();
    expect(row.autoExplain ?? undefined).toBeUndefined();
    expect(row.autoRunOnOpen ?? undefined).toBeUndefined();
    expect(row.autoSchemaAnalysis ?? undefined).toBeUndefined();
    expect(row.schemaSampleSize ?? undefined).toBeUndefined();
    expect(row.replicaSetName ?? undefined).toBeUndefined();
    expect(row.readPreference ?? undefined).toBeUndefined();
    expect(row.writeProtection ?? undefined).toBeUndefined();
    expect(row.sshConfig ?? undefined).toBeUndefined();
    expect(row.sslConfig ?? undefined).toBeUndefined();
    expect(row.username ?? undefined).toBeUndefined();
    expect(row.authMethod).toBe('none');
    // And the URI it rebuilt has none of the params those switches add.
    expect(row.uri).toBe('mongodb://127.0.0.1:27025');
  }, 60_000);

  it('reports a refused save, and keeps the form open', async () => {
    const edit = await openEdit({ synced: false });

    const before = rowNow();
    edit.connectionMode.set('form');
    edit.authMethod.set('x509');
    edit.x509CertificatePath.set('/certs/client.pem');

    // F — a save the sidecar refuses has no cheap real condition, and this is the path that
    // reaches `submit`'s catch. The fault is a server error response, as the wire carries one.
    harness.faults.failNext('providerProfiles.update', serverErrorResponse('database is locked'));
    await edit.submit();

    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'database is locked'
    });
    // The message lands on the NAME field, which is where the form shows a save failure.
    expect(edit.errors.value.name).toBe('database is locked');
    // Still open, and the row is exactly as it was.
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    await harness.root.api.refetchConnections();
    // No `waitFor` here, and deliberately: this asserts the row is UNCHANGED, so a read that is
    // one notification stale passes for the right reason rather than flaking. It does under-test
    // (a regression that DID write would slip past a pre-write read), and that is accepted rather
    // than papered over with a wait that cannot express "nothing happened".
    expect(rowNow().authMethod).toBe(before.authMethod);
    expect(rowNow().x509CertificatePath ?? undefined).toBeUndefined();
  }, 60_000);

  it('keeps only the SSH half its auth method uses, and drops two empty lists', async () => {
    const edit = await openEdit({ synced: false });
    edit.sshEnabled.set(true);
    edit.sshHost.set('bastion.example.com');
    edit.sshUsername.set('ops');
    // The password arm this time — its twin (privateKey) is in the first case, and each drops
    // the other's field rather than storing both.
    edit.sshAuthMethod.set('password');
    edit.sshPassword.set('tunnel-pw');
    edit.sshPrivateKeyPath.set('/keys/never-stored');
    // Write protection ON with nothing named: both lists are sent as ABSENT rather than as empty
    // arrays, which is what stops "protect everything" being read as "protect nothing named".
    edit.writeProtectionEnabled.set(true);
    edit.protectedDatabases.set([]);
    edit.protectedCollections.set([]);

    await edit.submit();
    await waitFor(() => harness.fakes.modals.closed.includes('edit-connection'), {
      label: 'the modal closes itself'
    });
    await harness.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => rowNow()?.sshConfig?.host === 'bastion.example.com', {
      label: 'the ssh half lands in the projection'
    });

    expect(rowNow().sshConfig).toMatchObject({
      enabled: true,
      host: 'bastion.example.com',
      username: 'ops',
      authMethod: 'password'
    });
    // The renderer reads no secret: the view says the SSH password is stored.
    expect((await profileView(harness.trpc, editableId)).secrets.sshPassword).toBe('stored');
    expect(rowNow().sshConfig.privateKeyPath).toBeUndefined();
    expect(rowNow().writeProtection).toEqual({ enabled: true });
  }, 60_000);

  it('cancelling mid-save hides the save, it does not undo it', async () => {
    const edit = await openEdit({ synced: false });
    edit.name.set('cancelled-edit');

    // An edit has no pre-flight test, so the cancel lands on the write itself — and the token is
    // only consulted AFTER it. **This is the sharpest form of the filed "Cancel does not cancel"
    // finding**: the row really is renamed, while the modal stays open, says nothing, and does
    // not refresh the tree. The user is left looking at a form that appears not to have saved.
    const pending = edit.submit();
    edit.handleCancelRequest();
    await pending;

    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    expect(harness.fakes.toasts.some((toast) => toast.level === 'success')).toBe(false);
    await harness.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => rowNow()?.name === 'cancelled-edit', {
      label: 'the rename the cancel did not undo'
    });
    expect(rowNow().name).toBe('cancelled-edit');

    // Put the name back, so a later case reads the fixture it expects.
    await editConnection(harness.trpc, {
      id: editableId,
      name: 'editable-connection',
      uri: rowNow().uri
    });
    await harness.root.api.refetchConnections();
  }, 60_000);

  it('says nothing when a cancelled save also fails', async () => {
    const edit = await openEdit({ synced: false });
    edit.name.set('never-stored');

    // The catch has its own copy of the token check, and it is the arm that decides whether a
    // save the user already dismissed still lands an error on the name field. F for the
    // rejection: an edit that has passed the name-conflict check has nothing left to fail on.
    // A name alone saves through `updateDisplay`, so that is the write that fails.
    harness.faults.failNext('providerProfiles.updateDisplay', new Error('database is locked'));
    const pending = edit.submit();
    edit.handleCancelRequest();
    await pending;

    expect(harness.fakes.toasts).toEqual([]);
    expect(edit.errors.value.name).toBeUndefined();
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    await harness.root.api.refetchConnections();
    // No `waitFor` here, and deliberately: this asserts the row is UNCHANGED, so a read that is
    // one notification stale passes for the right reason rather than flaking. It does under-test
    // (a regression that DID write would slip past a pre-write read), and that is accepted rather
    // than papered over with a wait that cannot express "nothing happened".
    expect(rowNow().name).toBe('editable-connection');
  }, 60_000);

  afterAll(async () => {
    await fixture?.drop();
  });
});

describe('the auto-generated name', () => {
  it('names a connection after its host, and de-duplicates the second one', async () => {
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('127.0.0.1');
    modal.port.set(27025);
    modal.name.set('');

    await modal.submit();

    // The generated name is written BACK into the field, so the user sees what was stored.
    // A non-default port is part of it; the seeded default 27017 would not be.
    expect(modal.name.value).toBe('127.0.0.1:27025');
    await waitFor(() => harness.fakes.modals.closed.includes('add-connection'), {
      label: 'the modal closes itself'
    });

    // A second one with the same host cannot take the same name, so it takes the next.
    await harness.root.api.refetchConnections();
    modal = await open();
    modal.connectionMode.set('form');
    modal.host.set('127.0.0.1');
    modal.port.set(27025);
    modal.name.set('');
    await modal.submit();
    expect(modal.name.value).toBe('127.0.0.1:27025 (2)');
  }, 90_000);

  it('reads the name out of the URI when that is the mode, and leaves a default port out', async () => {
    modal = await open();
    modal.connectionMode.set('uri');
    // The URI branch of the generator, which parses the string rather than reading the fields.
    // Port 27017 is the default, so it is NOT part of the name; the database is.
    modal.uri.set('mongodb://unreachable.invalid:27017/shop');
    modal.timeoutMs.set(2000);
    modal.name.set('');

    // The name is resolved BEFORE any async work, so it is written into the field even though
    // the add-mode pre-flight test then fails and nothing is saved.
    await modal.submit();

    expect(modal.name.value).toBe('unreachable.invalid/shop');
    expect(modal.testStatus.value).toBe('error');
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    await harness.root.api.refetchConnections();
    // No `waitFor` here, and deliberately: this asserts the row is UNCHANGED, so a read that is
    // one notification stale passes for the right reason rather than flaking. It does under-test
    // (a regression that DID write would slip past a pre-write read), and that is accepted rather
    // than papered over with a wait that cannot express "nothing happened".
    expect(
      harness.root.api.connections.peek()?.some((c) => c.name === 'unreachable.invalid/shop')
    ).toBe(false);

    // A URI the scheme check accepts but the PARSER cannot read — someone who typed the prefix
    // and stopped. The generator falls back to `localhost` rather than throwing on the way to a
    // save that was going to fail anyway.
    modal.uri.set('mongodb://');
    modal.name.set('');
    await modal.submit();
    expect(modal.name.value).toBe('localhost');
  }, 60_000);
});

describe('the pending gauges and the token behind Cancel', () => {
  it('drops a test the user cancelled, without stopping it', async () => {
    modal = await open();
    modal.uri.set(MONGO_URI);

    const pending = modal.handleTestConnection();
    expect(modal.testStatus.value).toBe('testing');
    expect(modal.isLoading.value).toBe(true);

    // Cancel drops the three gauges and the status immediately…
    modal.handleCancelRequest();
    expect(modal.testStatus.value).toBe('idle');
    expect(modal.isLoading.value).toBe(false);

    await pending;
    // …and when the request the user "cancelled" comes back successful, its result is
    // discarded: no toast, no status change. **The abort token never reaches the sidecar**
    // (filed) — the call really did happen, which is what the wire count says.
    expect(modal.testStatus.value).toBe('idle');
    expect(harness.fakes.toasts).toEqual([]);
    expect(wireCalls('providerProfiles.test')).toBe(1);
  }, 60_000);

  it('lets the later of two overlapping tests own the gauge', async () => {
    modal = await open();
    modal.uri.set(MONGO_URI);

    // The first attempt is made to fail immediately (F), which is what fixes the ordering:
    // it settles while the second — a real round trip — is still going. Any real pair would
    // race, and the branch under test is about which of the two writes the flag.
    harness.faults.failNext('providerProfiles.test', new Error('superseded attempt'));
    const first = modal.handleTestConnection();
    const second = modal.handleTestConnection();
    expect(modal.isLoading.value).toBe(true);

    await first;
    // The superseded attempt neither reports its failure nor releases the gauge the second
    // one is holding — without the attempt check the Save button would go live here while the
    // footer still offered to cancel.
    expect(modal.testStatus.value).toBe('testing');
    expect(harness.fakes.toasts).toEqual([]);
    expect(modal.isLoading.value).toBe(true);

    await second;
    expect(modal.testStatus.value).toBe('success');
    expect(modal.isLoading.value).toBe(false);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({ message: 'Connection successful!' });
  }, 60_000);

  it('a submit cancelled during its pre-flight test creates nothing', async () => {
    modal = await open();
    modal.name.set('cancelled-add');
    modal.uri.set(MONGO_URI);

    // Add mode tests before it saves, so a cancel during that test returns at the check right
    // after it — the connection is never created, which is the one place the fake cancel does
    // what its label says.
    const pending = modal.submit();
    expect(modal.testStatus.value).toBe('testing');
    modal.handleCancelRequest();
    await pending;

    expect(modal.testStatus.value).toBe('idle');
    expect(wireCalls('providerProfiles.create')).toBe(0);
    expect(harness.root.api.modal.api.peek()).not.toBeNull();
    await harness.root.api.refetchConnections();
    // No `waitFor` here, and deliberately: this asserts the row is UNCHANGED, so a read that is
    // one notification stale passes for the right reason rather than flaking. It does under-test
    // (a regression that DID write would slip past a pre-write read), and that is accepted rather
    // than papered over with a wait that cannot express "nothing happened".
    expect(harness.root.api.connections.peek()?.some((c) => c.name === 'cancelled-add')).toBe(
      false
    );
  }, 60_000);

  it('a submit cancelled during a FAILING pre-flight test says nothing either', async () => {
    modal = await open();
    modal.name.set('cancelled-add-failure');
    modal.connectionMode.set('form');
    modal.host.set('127.0.0.1');
    modal.port.set(27999);
    modal.timeoutMs.set(2000);

    // The catch has its own copy of the check, and it is the arm that decides whether a failure
    // the user already dismissed still shouts at them.
    const pending = modal.submit();
    modal.handleCancelRequest();
    await pending;

    expect(modal.testStatus.value).toBe('idle');
    expect(harness.fakes.toasts).toEqual([]);
    expect(wireCalls('providerProfiles.create')).toBe(0);
  }, 60_000);
});

describe('enterprise auth', () => {
  /**
   * The payload fields for X.509, LDAP, Kerberos and AWS-IAM, stored through the real sidecar.
   *
   * Its own harness, and each method is saved through an EDIT, because add mode would test the
   * connection first and a certificate this runner does not have cannot authenticate against
   * `mongodb-plain`.
   */
  let enterprise: IntegrationHarness;
  let enterpriseId: string;

  const enterpriseRow = () =>
    enterprise.root.api.connections.peek()?.find((c) => c.id === enterpriseId) as any;

  const openEnterpriseEdit = async (): Promise<ConnectionModalApi> => {
    await enterprise.root.api.refetchConnections();
    const profile = await enterprise.trpc.providerProfiles.get.query({
      connectionId: enterpriseId
    });
    if (profile.availability !== 'available' || profile.providerId !== 'mongodb')
      throw new Error('the row is MongoDB');
    return await openConnectionForm<ConnectionModalApi, 'edit-connection'>(
      enterprise,
      'edit-connection',
      {
        mode: 'edit',
        profile
      }
    );
  };

  beforeAll(async () => {
    enterprise = await createIntegrationHarness({ isolate: true });
    await waitFor(() => enterprise.root.api.isConnectionsLoading.peek() === false, {
      label: 'connections load'
    });
    const created = await addConnection(enterprise.trpc, {
      name: 'enterprise-connection',
      uri: MONGO_URI
    });
    enterpriseId = created.id;
    await enterprise.root.api.refetchConnections();
  }, 180_000);

  afterAll(async () => {
    enterprise.fakes.deps.modals?.closeAll();
    await enterprise?.dispose();
  });

  it('stores each enterprise method’s own fields and only its own', async () => {
    let edit = await openEnterpriseEdit();

    edit.connectionMode.set('form');
    edit.host.set('127.0.0.1');
    edit.port.set(27025);
    edit.authMethod.set('x509');
    edit.x509CertificatePath.set('/certs/client.pem');
    edit.x509Passphrase.set('cert-pw');
    // Filled and expected NOT to be stored: each method's payload keeps its own fields only.
    edit.ldapUsername.set('ldap-bob');
    edit.kerberosServiceName.set('mongodb-svc');
    edit.awsAccessKeyId.set('AKIA');
    await edit.submit();
    await waitFor(() => enterprise.root.api.modal.api.peek() === null, { label: 'the x509 save' });
    await enterprise.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => enterpriseRow()?.authMethod === 'x509', { label: 'the x509 payload' });
    expect(enterpriseRow()).toMatchObject({
      authMethod: 'x509',
      x509CertificatePath: '/certs/client.pem'
    });
    expect(
      (await profileView(enterprise.trpc, enterpriseId)).secrets.x509CertificatePassphrase
    ).toBe('stored');
    expect(enterpriseRow().ldapUsername).toBeUndefined();
    expect(enterpriseRow().kerberosServiceName).toBeUndefined();
    expect(enterpriseRow().awsAccessKeyId).toBeUndefined();
    // `username` / `authSource` / `savePassword` belong to the credential methods only.
    expect(enterpriseRow().username).toBeUndefined();
    expect(enterpriseRow().savePassword).toBeUndefined();

    // LDAP is the one non-credential method that DOES carry a password — its own arm of that
    // three-way ternary, and the reason the arm exists.
    edit = await openEnterpriseEdit();
    edit.connectionMode.set('form');
    edit.authMethod.set('ldap');
    edit.ldapUsername.set('ldap-bob');
    edit.password.set('ldap-pw');
    await edit.submit();
    await waitFor(() => enterprise.root.api.modal.api.peek() === null, { label: 'the ldap save' });
    await enterprise.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => enterpriseRow()?.authMethod === 'ldap', { label: 'the ldap payload' });
    expect(enterpriseRow()).toMatchObject({
      authMethod: 'ldap',
      ldapUsername: 'ldap-bob'
    });
    expect((await profileView(enterprise.trpc, enterpriseId)).secrets.password).toBe('stored');
    expect(enterpriseRow().x509CertificatePath).toBeUndefined();

    // Kerberos: the service name and the credential cache, and nothing else.
    edit = await openEnterpriseEdit();
    edit.connectionMode.set('form');
    edit.authMethod.set('kerberos');
    edit.kerberosServiceName.set('mongodb-svc');
    edit.kerberosCredentialCache.set('/tmp/krb5cc_1000');
    await edit.submit();
    await waitFor(() => enterprise.root.api.modal.api.peek() === null, {
      label: 'the kerberos save'
    });
    await enterprise.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => enterpriseRow()?.authMethod === 'kerberos', {
      label: 'the kerberos payload'
    });
    expect(enterpriseRow()).toMatchObject({
      authMethod: 'kerberos',
      kerberosServiceName: 'mongodb-svc',
      kerberosCredentialCache: '/tmp/krb5cc_1000'
    });
    expect(enterpriseRow().ldapUsername).toBeUndefined();
    // Kerberos uses no password, so the save removed the LDAP one (rule 1b).
    expect((await profileView(enterprise.trpc, enterpriseId)).secrets.password).toBe('none');

    // AWS IAM: all three keys, the two secret ones encrypted at rest; the view says they are stored.
    edit = await openEnterpriseEdit();
    edit.connectionMode.set('form');
    edit.authMethod.set('aws-iam');
    edit.awsAccessKeyId.set('AKIAEXAMPLE');
    edit.awsSecretAccessKey.set('secret-key');
    edit.awsSessionToken.set('session-token');
    await edit.submit();
    await waitFor(() => enterprise.root.api.modal.api.peek() === null, { label: 'the aws save' });
    await enterprise.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => enterpriseRow()?.authMethod === 'aws-iam', { label: 'the aws payload' });
    expect(enterpriseRow()).toMatchObject({
      authMethod: 'aws-iam',
      awsAccessKeyId: 'AKIAEXAMPLE'
    });
    const awsView = await profileView(enterprise.trpc, enterpriseId);
    expect([awsView.secrets.awsSecretAccessKey, awsView.secrets.awsSessionToken]).toEqual([
      'stored',
      'stored'
    ]);
    expect(enterpriseRow().kerberosServiceName).toBeUndefined();
  }, 180_000);

  it('the same save in URI mode keeps none of them — the finding, from the server’s side', async () => {
    const edit = await openEnterpriseEdit();
    // Everything the form has, but the mode says the URI owns the auth — so `effectiveAuthMethod`
    // is 'none' and every enterprise field is sent as `undefined`. The row that comes back is
    // what the user is left with after using the "Connection String" button (filed).
    edit.connectionMode.set('uri');
    edit.uri.set(MONGO_URI);
    edit.authMethod.set('x509');
    edit.x509CertificatePath.set('/certs/client.pem');
    edit.awsAccessKeyId.set('AKIAEXAMPLE');

    await edit.submit();
    await waitFor(() => enterprise.root.api.modal.api.peek() === null, {
      label: 'the uri-mode save'
    });
    await enterprise.root.api.refetchConnections();
    // `refetchConnections()` resolves on the REQUEST; the projection every reader below sees
    // catches up on the notification behind it, so a read on the next line is a race a fast
    // machine wins (the same class `openEdit` guards, and the way this file failed on CI).
    await waitFor(() => enterpriseRow()?.authMethod === 'none', {
      label: 'the uri-mode save clearing the auth fields'
    });

    expect(enterpriseRow().authMethod).toBe('none');
    expect(enterpriseRow().x509CertificatePath).toBeUndefined();
    expect(enterpriseRow().awsAccessKeyId).toBeUndefined();
    expect(enterpriseRow().uri).toBe(MONGO_URI);
  }, 120_000);
});
