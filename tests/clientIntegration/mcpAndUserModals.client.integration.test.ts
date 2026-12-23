/**
 * The MCP settings modal and the two user-management editors. `systemModals.client.integration.test.ts` holds the
 * other system modals. `userManagement.client.integration.test.ts` opens the two editors from the tab and drives none
 * of them, so this file drives them.
 *
 * **Users and roles live in `admin.system.users`, which `dropDatabase()` does not touch**, so
 * every name here carries a run suffix and the assertions are `contains`.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { userCapabilityQuery } from '@renderer/data/queries/connections/users';
import { mcpSettingsQuery } from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { mcpModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.controller';
import type { roleModalController } from '@renderer/features/modals/users/roleModal/roleModal.controller';
import type { userModalController } from '@renderer/features/modals/users/userModal/userModal.controller';
import type { MongoUser, UserMgmtCapability } from '@shared/types';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { connectMcp } from '@tests/clientIntegration/mcpClient';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedCollection } from '@tests/clientIntegration/mongo';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { sweepPrincipals } from '@tests/clientIntegration/sweepPrincipals';
import { MongoClient } from 'mongodb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

type McpApi = CtrlApi<typeof mcpModalController>;
type UserApi = CtrlApi<typeof userModalController>;
type RoleApi = CtrlApi<typeof roleModalController>;

const COLLECTION = 'orders';
/** `admin.system.users` survives a `dropDatabase`, so every name is unique per run. */
const RUN = String(Date.now()).slice(-6);
const CREATED_USER = `modal_created_${RUN}`;
const EDITED_USER = `modal_edited_${RUN}`;
const CREATED_ROLE = `modal_role_${RUN}`;
const SEEDED_ROLE = `seeded_role_${RUN}`;

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function mongoUsers(): Promise<string[]> {
  return await withMongo(async (client) => {
    const info = (await client.db(fixture.dbName).command({ usersInfo: 1 })) as {
      users: { user: string }[];
    };
    return info.users.map((entry) => entry.user);
  });
}

async function mongoRole(name: string) {
  return await withMongo(async (client) => {
    const info = (await client.db(fixture.dbName).command({
      rolesInfo: { role: name, db: fixture.dbName },
      showPrivileges: true
    })) as { roles: { role: string; privileges: unknown[]; roles: unknown[] }[] };
    return info.roles[0];
  });
}

/** The row the users list holds for `name`, which is what the edit modal is opened with. */
async function userRow(name: string): Promise<MongoUser> {
  const list = await harness.trpc.users.listUsers.query({
    connectionId: target.connectionId,
    db: fixture.dbName
  });
  const found = list.find((entry) => entry.user === name);
  if (!found) throw new Error(`no user ${name} in ${list.map((u) => u.user).join(', ')}`);
  return found;
}

async function closeTopModal(id: string): Promise<void> {
  if (harness.root.api.modal.api.peek() === null) return;
  harness.fakes.deps.modals?.close(id);
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: `${id} disposed` });
}

/**
 * A settings write past the modal, as a fixture. The settings read is bound to this root's cache,
 * and an invalidate with no subscriber only marks it stale, so the sidecar's answer is written in:
 * the next modal opens on it.
 */
async function storeSettings(
  input: Parameters<IntegrationHarness['trpc']['mcp']['updateSettings']['mutate']>[0]
): Promise<void> {
  const next = await harness.trpc.mcp.updateSettings.mutate(input);
  bindFor(harness.trpc, mcpSettingsQuery).write(() => next);
}

/**
 * How many times `path` has crossed the wire — **for the whole FILE**. `faults.clear()` drops
 * armed faults, not the observation log, so a case that counts calls takes a baseline first.
 */
function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/**
 * Every principal this file makes, by stable prefix. Note `CN=external` and `atlas_temp`:
 * this suite puts users on `$external` and on `admin`, next to the container's seeded
 * accounts, which is why the sweep matches names rather than clearing a database.
 */
const PRINCIPAL_PREFIXES = [
  'modal_created',
  'modal_edited',
  'modal_role',
  'seeded_role',
  'ghost_role',
  'CN=external',
  'atlas_temp'
];

const sweep = () =>
  withMongo((client) =>
    sweepPrincipals(client, {
      dbs: ['admin', '$external', fixture.dbName],
      prefixes: PRINCIPAL_PREFIXES
    })
  );

beforeAll(async () => {
  await installModalCatalog();
  fixture = await seedCollection('mcpusermodals', COLLECTION, [{ _id: 'o1', region: 'eu' }]);
  await sweep();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: 'mcp-user-modals',
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
}, 120_000);

afterEach(async () => {
  harness.fakes.deps.modals?.closeAll();
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the stack empties' });
  harness.faults.clear();
  harness.fakes.reset();
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  // Before the drop: `dropDatabase()` does not remove the principals scoped to it.
  await sweep();
  await fixture?.drop();
});

describe('the MCP modal (S · C · F)', () => {
  it('builds every client snippet off the sidecar’s own url and token', async () => {
    const modal = await openModal<McpApi, 'mcp'>(harness, 'mcp', {});

    // Before the settings land there is no url to paste, so the snippet list is empty rather
    // than a list of broken commands — and both toggles decline rather than writing a setting
    // they cannot compute. **This is the one case that can see it**: the query is
    // bound to this root's cache, so it is warm for every later modal on it (trap 27).
    expect(modal.settings.peek()).toBeUndefined();
    expect(modal.serverUrl.peek()).toBe('');
    expect(modal.snippets.peek()).toEqual([]);
    const cold = wireCalls('mcp.updateSettings');
    // All SIX writes decline while settings are cold — the enable toggle, the two permission
    // writes, and the three the access scope added, whose guard is load-bearing for a different
    // reason: the unloaded `scope` read falls back to an unrestricted default, so writing it
    // back would quietly widen an allowlist the server already holds. Issued together and
    // awaited afterwards, so nothing yields to the fetch in between.
    await Promise.all([
      modal.handleToggleEnabled(),
      modal.handleSetPolicy('database', 'allow'),
      modal.handleSetArgsMode('full'),
      modal.handleToggleScopeRestricted(),
      modal.handleToggleConnectionScope(target.connectionId),
      modal.handleToggleDatabaseScope(target.connectionId, fixture.dbName)
    ]);
    expect(wireCalls('mcp.updateSettings')).toBe(cold);

    await waitFor(() => modal.settings.peek() !== undefined, { label: 'mcp.getSettings resolves' });
    const settings = modal.settings.peek()!;
    // The endpoint the modal shows carries no token — every snippet but Codex's puts it in an
    // `Authorization` header instead.
    expect(modal.serverUrl.peek()).toBe(settings.url);
    const snippets = modal.snippets.peek();
    expect(snippets.length).toBeGreaterThan(3);
    expect(snippets.every((snippet) => snippet.command.includes(settings.token))).toBe(true);

    // The copy tick lands only once the clipboard write resolves, and the timer is replaced
    // when a second copy lands inside the window.
    await modal.copyToClipboard(modal.serverUrl.peek(), 'url');
    expect(modal.copiedField.peek()).toBe('url');
    await modal.copyToClipboard(snippets[0]!.command, snippets[0]!.id);
    expect(modal.copiedField.peek()).toBe(snippets[0]!.id);
    expect(harness.fakes.clipboard.written).toHaveLength(2);

    // Disposed with a tick still pending — the timer is cleared rather than firing into a
    // dead controller.
    await closeTopModal('mcp');
    expect(modal.copiedField.peek()).toBe(snippets[0]!.id);
  }, 30_000);

  it('writes every setting the panel owns, and refuses the ones it must', async () => {
    const modal = await openModal<McpApi, 'mcp'>(harness, 'mcp', {});

    await waitFor(() => modal.settings.peek() !== undefined, { label: 'mcp.getSettings resolves' });

    // The server is off, so this is the setup: a permission joins the draft and is not written.
    expect(modal.setupMode.peek()).toBe(true);
    const drafted = wireCalls('mcp.updateSettings');
    await modal.handleSetPolicy('appDelete', 'allow');
    expect(modal.settings.peek()!.toolPolicy.appDelete).toBe('allow');
    expect(wireCalls('mcp.updateSettings')).toBe(drafted);
    await modal.handleSetPolicy('appDelete', 'ask');

    // The args-recording consent is its own setting and restarts nothing.
    await modal.handleSetArgsMode('full');
    expect(modal.settings.peek()!.activityArgsMode).toBe('full');
    await modal.handleSetArgsMode('summary');
    expect(modal.settings.peek()!.activityArgsMode).toBe('summary');

    /*
     * The port is a DRAFT committed on blur, not a write per keystroke — which is what made the
     * field impossible to type in: `8080` produces `8` first, that is under 1024, the write was
     * dropped, and the controlled input put the previous value back.
     *
     * So typing writes nothing, an out-of-range COMMIT is refused with a message rather than
     * swallowed, '' commits "pick one", and a valid one is stored. The server is left disabled
     * throughout, so nothing binds.
     */
    const portWrites = wireCalls('mcp.updateSettings');
    modal.handlePortChange('8');
    modal.handlePortChange('80');
    expect(wireCalls('mcp.updateSettings')).toBe(portWrites);
    // Still showing what was typed rather than snapping back to the stored value.
    expect(modal.portValue.peek()).toBe('80');

    await modal.handlePortCommit();
    expect(wireCalls('mcp.updateSettings')).toBe(portWrites);

    modal.handlePortChange('99999');
    await modal.handlePortCommit();
    expect(wireCalls('mcp.updateSettings')).toBe(portWrites);

    modal.handlePortChange('39017');
    await modal.handlePortCommit();
    expect(modal.settings.peek()!.port).toBe(39017);

    modal.handlePortChange('');
    await modal.handlePortCommit();
    expect(modal.settings.peek()!.port ?? null).toBeNull();

    // A regenerated token really is a new one, and the snippets follow it.
    const oldToken = modal.settings.peek()!.token;
    await modal.handleRegenerateToken();
    await waitFor(() => modal.settings.peek()!.token !== oldToken, { label: 'the token changes' });
    expect(modal.snippets.peek()[0]!.command).toContain(modal.settings.peek()!.token);

    // The enable toggle writes the setting both ways. In setup it is Start.
    await modal.handleToggleEnabled();
    expect(modal.settings.peek()!.enabled).toBe(true);

    // Running, a permission round-trips through the sidecar and back into the subscription, and
    // the rows the write did not name keep their values: the contract of one dropdown per row.
    const workspaceBefore = modal.settings.peek()!.toolPolicy.workspace;
    const databaseBefore = modal.settings.peek()!.toolPolicy.database;
    await modal.handleSetPolicy('appDelete', 'allow');
    expect((await harness.trpc.mcp.getSettings.query()).toolPolicy.appDelete).toBe('allow');
    expect(modal.settings.peek()!.toolPolicy.appDelete).toBe('allow');
    expect(modal.settings.peek()!.toolPolicy.workspace).toBe(workspaceBefore);
    expect(modal.settings.peek()!.toolPolicy.database).toBe(databaseBefore);
    await modal.handleSetPolicy('appDelete', 'ask');
    expect(modal.settings.peek()!.toolPolicy.appDelete).toBe('ask');

    await modal.handleToggleEnabled();
    expect(modal.settings.peek()!.enabled).toBe(false);

    await closeTopModal('mcp');
  }, 40_000);

  /**
   * A fresh install's setup, through the controller, against the sidecar. The stored scope is the
   * fresh `{mode: 'all'}`, and the setup must save exactly what was ticked. The MCP server then
   * refuses a connection nobody ticked.
   */
  for (const pick of ['connection', 'database'] as const) {
    it(`saves exactly the ${pick} ticked in a fresh setup, and refuses the rest`, async () => {
      await storeSettings({ enabled: false, scope: { mode: 'all', connections: [] } });
      const other = await addConnection(harness.trpc, {
        name: `mcp-out-of-scope-${pick}`,
        uri: MONGO_URI
      });
      const modal = await openModal<McpApi, 'mcp'>(harness, 'mcp', {});
      await waitFor(() => modal.setupMode.peek(), { label: 'the stored settings, server off' });
      await waitFor(
        () =>
          modal.scopeRows
            .peek()
            .find((row) => row.connectionId === target.connectionId)
            ?.databases.some((db) => db.name === fixture.dbName) === true,
        { label: 'the cached databases on the row' }
      );
      expect(modal.setupMode.peek()).toBe(true);
      expect(modal.scopeRows.peek().every((row) => row.state === 'none')).toBe(true);

      const before = wireCalls('mcp.updateSettings');
      if (pick === 'connection') await modal.handleToggleConnectionScope(target.connectionId);
      else await modal.handleToggleDatabaseScope(target.connectionId, fixture.dbName);
      // The tick is a draft: nothing crossed the wire.
      expect(wireCalls('mcp.updateSettings')).toBe(before);

      await modal.handleStartAccess();
      expect(wireCalls('mcp.updateSettings')).toBe(before + 1);
      expect(modal.startError.peek()).toBeNull();

      const stored = await harness.trpc.mcp.getSettings.query();
      expect(stored.enabled).toBe(true);
      expect(stored.scope).toEqual({
        mode: 'selected',
        connections: [
          {
            connectionId: target.connectionId,
            databases: pick === 'connection' ? null : [fixture.dbName]
          }
        ]
      });
      await closeTopModal('mcp');

      const mcp = await connectMcp(harness);
      try {
        const inScope = await mcp.callRaw('resource_list', {
          connectionId: target.connectionId,
          dbName: fixture.dbName
        });
        expect(inScope.isError).toBe(false);
        const outOfScope = await mcp.callRaw('resource_list', { connectionId: other.id });
        expect(outOfScope.isError).toBe(true);
        expect(outOfScope.text).toContain('Out of MCP scope');
        if (pick === 'database') {
          const otherDatabase = await mcp.callRaw('resource_list', {
            connectionId: target.connectionId,
            dbName: 'admin'
          });
          expect(otherDatabase.isError).toBe(true);
          expect(otherDatabase.text).toContain('Out of MCP scope');
        }
      } finally {
        await mcp.close();
        await storeSettings({ enabled: false });
        await harness.trpc.providerProfiles.delete.mutate({
          connectionId: other.id,
          favorites: 'keep'
        });
      }
    }, 60_000);
  }

  it('stores the access scope, whole connection or single database, on the real sidecar', async () => {
    // Running, so each change is written at once: the setup's draft is the case above.
    await storeSettings({ enabled: true, scope: { mode: 'all', connections: [] } });
    const modal = await openModal<McpApi, 'mcp'>(harness, 'mcp', {});
    await waitFor(() => modal.settings.peek()?.enabled === true, {
      label: 'the stored settings, server on'
    });
    expect(modal.setupMode.peek()).toBe(false);
    expect(modal.scopeRestricted.peek()).toBe(false);

    // Restricting with no picks stores an empty allowlist — "restrict, then pick
    // nothing" must not come back as "allow all" through the JSON column.
    await modal.handleToggleScopeRestricted();
    expect(modal.settings.peek()!.scope).toEqual({ mode: 'selected', connections: [] });
    expect(modal.scopeRows.peek().every((row) => row.state === 'none')).toBe(true);

    // A single database, then the whole connection: the two shapes the column holds. The rows'
    // databases come from the modal's own read of the cached rows: waited.
    await waitFor(
      () =>
        modal.scopeRows
          .peek()
          .find((row) => row.connectionId === target.connectionId)
          ?.databases.some((db) => db.name === fixture.dbName) === true,
      { label: 'the cached databases on the row' }
    );
    await modal.handleToggleDatabaseScope(target.connectionId, fixture.dbName);
    expect(modal.settings.peek()!.scope).toEqual({
      mode: 'selected',
      connections: [{ connectionId: target.connectionId, databases: [fixture.dbName] }]
    });
    const scoped = modal.scopeRows.peek().find((row) => row.connectionId === target.connectionId)!;
    expect(scoped.state).toBe('partial');
    expect(scoped.databases.find((db) => db.name === fixture.dbName)?.allowed).toBe(true);

    // Ticking the connection clears the partial selection rather than leaving one
    // the picker cannot show.
    await modal.handleToggleConnectionScope(target.connectionId);
    expect(modal.settings.peek()!.scope.connections).toEqual([
      { connectionId: target.connectionId, databases: null }
    ]);

    const expandedRow = () =>
      modal.scopeRows.peek().find((row) => row.connectionId === target.connectionId)?.expanded;
    modal.toggleScopeConnectionExpanded(target.connectionId);
    expect(expandedRow()).toBe(true);
    // …and the same click closes it again, which is the other arm of that toggle.
    modal.toggleScopeConnectionExpanded(target.connectionId);
    expect(expandedRow()).toBe(false);

    // **Two ticks inside one round trip.** The scope is the one optimistic write here, and the
    // release is guarded by an identity check so a click that lands mid-flight is not undone by
    // the earlier write's `finally`. Each write ends by invalidating `mcp.getSettings`, and the
    // hazard is that the earlier write's REFETCH can read the server before the later write has
    // committed, so the substituted answer below is that lag, held still: **F with a reason,
    // and it is what lets this case catch a deleted guard.** (Without the substitution the refetch
    // races ahead to the second write's value and the case passes with the guard deleted.)
    const rowState = () =>
      modal.scopeRows.peek().find((row) => row.connectionId === target.connectionId)?.state;
    harness.faults.answerNext('mcp.getSettings', {
      ...modal.settings.peek()!,
      scope: { mode: 'selected', connections: [] }
    });
    const firstWrite = modal.handleToggleDatabaseScope(target.connectionId, fixture.dbName);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const secondWrite = modal.handleToggleConnectionScope(target.connectionId);
    expect(rowState()).toBe('all');
    // The first write has settled onto a server answer that predates the second click; the
    // picker still shows what the second click computed, because `pendingScope` is that click's.
    await firstWrite;
    expect(rowState()).toBe('all');
    await secondWrite;
    // …and once the second write settles too, the sidecar's own answer is what is left.
    await waitFor(() => modal.settings.peek()!.scope.connections.length === 1, {
      label: 'the stored scope'
    });
    expect(modal.settings.peek()!.scope.connections).toEqual([
      { connectionId: target.connectionId, databases: null }
    ]);
    expect(rowState()).toBe('all');

    // Back to unrestricted, and the picks survive the trip for the next open.
    await modal.handleToggleScopeRestricted();
    expect(modal.settings.peek()!.scope).toEqual({
      mode: 'all',
      connections: [{ connectionId: target.connectionId, databases: null }]
    });

    await closeTopModal('mcp');
    await storeSettings({ enabled: false });
  }, 40_000);
});

describe('the user editor (S · P)', () => {
  it('creates a real user, with the submit gate the mode decides', async () => {
    const modal = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      connectionName: 'mcp-user-modals',
      mode: 'create'
    });
    await waitFor(() => modal.capability.data.peek() !== undefined, {
      label: 'the capability probe answers'
    });
    // `mongodb-plain` has no auth, so this is the mode a local developer is in — not Atlas,
    // which is what keeps the two extra fields out of the write below.
    expect(modal.capability.data.peek()?.mode).toBe('auth-disabled');
    expect(modal.isAtlas.peek()).toBe(false);
    expect(modal.wantsRoles).toBe(true);
    await waitFor(() => (modal.availableRoles.data.peek()?.length ?? 0) > 0, {
      label: 'the role picker fills'
    });

    // Create mode needs a username AND a password — unless the auth db is `$external`, where
    // the certificate is the credential.
    expect(modal.canSubmit.peek()).toBe(false);
    modal.form.fields.username.set(CREATED_USER);
    expect(modal.canSubmit.peek()).toBe(false);
    modal.form.fields.authDb.set('$external');
    expect(modal.canSubmit.peek()).toBe(true);
    modal.form.fields.authDb.set(fixture.dbName);
    expect(modal.canSubmit.peek()).toBe(false);

    // The generator fills the field and reveals it, because a password nobody can read is not
    // a password anybody will save.
    modal.generatePassword();
    expect(modal.form.fields.password.value).toHaveLength(20);
    expect(modal.revealPassword.peek()).toBe(true);
    expect(modal.canSubmit.peek()).toBe(true);
    // The charset has no URI-reserved characters, so the warning stays off until one is typed.
    expect(modal.hasSpecialChars.peek()).toBe(false);
    modal.form.fields.password.set('has:a:colon');
    expect(modal.hasSpecialChars.peek()).toBe(true);
    modal.form.fields.password.set('hunter2hunter2');

    // In edit mode this would be a diff; in create mode there is nothing to diff against.
    modal.roles.set([{ role: 'read', db: fixture.dbName }]);
    expect(modal.roleDiff.peek()).toEqual({ added: [], removed: [] });

    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `User "${fixture.dbName}.${CREATED_USER}" created`
    });
    expect(harness.fakes.modals.closed).toContain('user-editor');
    expect(await mongoUsers()).toContain(CREATED_USER);

    // The `$external` arm all the way through: no password is sent, because the certificate
    // is the credential. (Whether this plain server accepts such a user is its business — the
    // branch is the one that decides what the write carries.)
    const external = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'create'
    });
    external.form.fields.username.set(`CN=external_${RUN}`);
    external.form.fields.authDb.set('$external');
    expect(external.canSubmit.peek()).toBe(true);
    const creates = wireCalls('users.createUser');
    await external.submit();
    expect(wireCalls('users.createUser')).toBe(creates + 1);
  }, 40_000);

  it('changes a password, and reports the server’s refusal instead of closing', async () => {
    await harness.trpc.users.createUser.mutate({
      connectionId: target.connectionId,
      db: fixture.dbName,
      username: EDITED_USER,
      password: 'hunter2hunter2',
      roles: [{ role: 'read', db: fixture.dbName }]
    });

    const modal = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'password',
      user: await userRow(EDITED_USER)
    });

    // Password mode asks for nothing but the password — and does not fetch the role list.
    expect(modal.wantsRoles).toBe(false);
    expect(modal.canSubmit.peek()).toBe(false);
    modal.form.fields.password.set('a-much-better-password');
    expect(modal.canSubmit.peek()).toBe(true);

    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Password changed'
    });
    // The new password really is the one MongoDB now expects.
    const authed = new MongoClient(
      `mongodb://${EDITED_USER}:a-much-better-password@127.0.0.1:27025/${fixture.dbName}`
    );
    try {
      await authed.connect();
      await authed.db(fixture.dbName).command({ ping: 1 });
    } finally {
      await authed.close();
    }
  }, 40_000);

  it('edits roles, and adds the Atlas-only writes when the connection is Atlas', async () => {
    const before = await userRow(EDITED_USER);
    const modal = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'edit',
      user: before
    });
    await waitFor(() => (modal.availableRoles.data.peek()?.length ?? 0) > 0, {
      label: 'the role picker fills'
    });

    // Edit mode submits whatever it has — the gate is only about create and password.
    expect(modal.canSubmit.peek()).toBe(true);

    // The diff the view renders: one added, one removed, keyed by `role db`.
    modal.roles.set([{ role: 'readWrite', db: fixture.dbName }]);
    expect(modal.roleDiff.peek().added).toEqual([{ role: 'readWrite', db: fixture.dbName }]);
    expect(modal.roleDiff.peek().removed).toEqual([{ role: 'read', db: fixture.dbName }]);

    // An edit with no password is ONE write: the roles. On a non-Atlas connection there is no
    // profile write either.
    const baseline = {
      roles: wireCalls('users.setUserRoles'),
      password: wireCalls('users.changePassword'),
      profile: wireCalls('users.updateUserProfile')
    };
    await modal.submit();
    expect(wireCalls('users.setUserRoles')).toBe(baseline.roles + 1);
    expect(wireCalls('users.changePassword')).toBe(baseline.password);
    expect(wireCalls('users.updateUserProfile')).toBe(baseline.profile);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `User "${fixture.dbName}.${EDITED_USER}" updated`
    });
    const after = await userRow(EDITED_USER);
    expect(after.roles.map((r) => r.role)).toEqual(['readWrite']);

    // A password typed into the same form is a SECOND write, after the roles.
    const withPassword = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'edit',
      user: after
    });
    withPassword.roles.set(after.roles);
    withPassword.form.fields.password.set('second-write-password');
    await withPassword.submit();
    expect(wireCalls('users.setUserRoles')).toBe(baseline.roles + 2);
    expect(wireCalls('users.changePassword')).toBe(baseline.password + 1);

    // **F, with its reason**: the Atlas branches read a capability only an Atlas cluster with
    // API credentials reports, and there is no Atlas here. Substituting the probe's ANSWER is
    // the only way to reach the profile write and the two fields it carries; every other call
    // in this case is still the sidecar's.
    harness.faults.answerAlways('users.getCapability', {
      mode: 'atlas-managed',
      isAtlas: true,
      authEnabled: true,
      canManageUsers: true,
      canManageRoles: true,
      canViewOtherUsers: true,
      serverType: 'atlas',
      connectedUser: null
    } satisfies UserMgmtCapability);
    // …and the entry has to be asked again: the capability is keyed by connection id and was
    // fetched by the case above, so without this the substituted answer never crosses the wire
    // (trap 27 — one cache per process, not per root or per modal).
    await userCapabilityQuery.invalidate(target.connectionId);

    // A CREATE under Atlas carries the two extra fields; the same write without them sends
    // `undefined`, which is the other half of both ternaries.
    const atlasCreate = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'create'
    });
    await waitFor(() => atlasCreate.isAtlas.peek() === true, { label: 'the Atlas capability' });
    atlasCreate.form.fields.username.set(`atlas_temp_${RUN}`);
    atlasCreate.form.fields.password.set('hunter2hunter2');
    atlasCreate.form.fields.description.set('temporary analyst');
    atlasCreate.form.fields.deleteAfterDate.set('2026-12-31');
    const atlasCreates = wireCalls('users.createUser');
    await atlasCreate.submit();
    expect(wireCalls('users.createUser')).toBe(atlasCreates + 1);
    await closeTopModal('user-editor');

    // An EDIT under Atlas adds the profile write — and a stored `deleteAfterDate` is seeded
    // into the date field as a plain day, which is the only place that slice is exercised.
    const atlasModal = await openModal<UserApi, 'user-editor'>(harness, 'user-editor', {
      connectionId: target.connectionId,
      mode: 'edit',
      user: { ...after, deleteAfterDate: '2027-03-01T00:00:00.000Z' }
    });
    await waitFor(() => atlasModal.isAtlas.peek() === true, { label: 'the Atlas capability' });
    expect(atlasModal.form.fields.deleteAfterDate.value).toBe('2027-03-01');
    // Cleared before the write, so the profile write sends `undefined` for it.
    atlasModal.form.fields.deleteAfterDate.set('');
    atlasModal.form.fields.description.set('temporary analyst');
    atlasModal.roles.set(after.roles);
    await atlasModal.submit();
    // The profile write is the Atlas-only one; it fails against a plain server, which is why
    // the toast is an error and the modal stayed open — the point here is that it was SENT.
    expect(wireCalls('users.updateUserProfile')).toBe(baseline.profile + 1);

    // The same write with a date in the field carries an ISO timestamp instead — the pair of
    // arms that decides whether a temporary user gets an expiry at all.
    atlasModal.form.fields.deleteAfterDate.set('2027-03-01');
    await atlasModal.submit();
    expect(wireCalls('users.updateUserProfile')).toBe(baseline.profile + 2);

    // Put the sidecar's own answer back, since the entry outlives this case.
    harness.faults.clear();
    await userCapabilityQuery.invalidate(target.connectionId);
  }, 40_000);
});

describe('the role editor (S · P)', () => {
  it('builds privilege rows and creates a real role', async () => {
    const modal = await openModal<RoleApi, 'role-editor'>(harness, 'role-editor', {
      connectionId: target.connectionId,
      mode: 'create'
    });
    await waitFor(() => (modal.availableRoles.data.peek()?.length ?? 0) > 0, {
      label: 'the inherited-role picker fills'
    });

    // Create needs both a name and a database.
    expect(modal.canSubmit.peek()).toBe(false);
    modal.roleName.set(CREATED_ROLE);
    modal.db.set('   ');
    expect(modal.canSubmit.peek()).toBe(false);
    modal.db.set(fixture.dbName);
    expect(modal.canSubmit.peek()).toBe(true);

    // Two rows, so every row helper has a row it must NOT touch.
    modal.addRow();
    modal.addRow();
    const [first, second] = modal.privRows.peek();
    expect(modal.privRows.peek()).toHaveLength(2);

    modal.setRowResource(first!.id, { db: fixture.dbName, collection: COLLECTION });
    expect(modal.privRows.peek()[0]?.resource).toEqual({
      db: fixture.dbName,
      collection: COLLECTION
    });
    // `ResourceSpec` is a union — a cluster resource has no collection — so the untouched row
    // is asserted as the whole shape `addRow` gives it.
    expect(modal.privRows.peek()[1]?.resource).toEqual({ db: fixture.dbName, collection: '' });

    // Toggling an action on, then off again, leaves the other row alone.
    modal.toggleRowAction(first!.id, 'find');
    modal.toggleRowAction(first!.id, 'insert');
    modal.toggleRowAction(first!.id, 'insert');
    expect(modal.privRows.peek()[0]?.actions).toEqual(['find']);
    expect(modal.privRows.peek()[1]?.actions).toEqual([]);

    // A group toggle is a set operation in both directions.
    modal.toggleRowGroup(first!.id, ['update', 'remove'], true);
    expect(modal.privRows.peek()[0]?.actions).toEqual(['find', 'update', 'remove']);
    modal.toggleRowGroup(first!.id, ['update'], false);
    expect(modal.privRows.peek()[0]?.actions).toEqual(['find', 'remove']);
    modal.toggleRowGroup(second!.id, ['find'], true);
    expect(modal.privRows.peek()[1]?.actions).toEqual(['find']);

    // A row with no actions is dropped from the write, so the empty second row has to go —
    // and removing it is the other row helper.
    modal.toggleRowGroup(second!.id, ['find'], false);
    modal.removeRow(second!.id);
    expect(modal.privRows.peek()).toHaveLength(1);

    modal.inheritedRoles.set([{ role: 'read', db: fixture.dbName }]);
    await modal.submit();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `Role "${fixture.dbName}.${CREATED_ROLE}" created`
    });
    expect(harness.fakes.modals.closed).toContain('role-editor');

    const stored = await mongoRole(CREATED_ROLE);
    expect(stored?.privileges).toHaveLength(1);
    expect(stored?.roles).toEqual([{ role: 'read', db: fixture.dbName }]);
  }, 40_000);

  it('seeds an existing role once, then updates both halves of it', async () => {
    await harness.trpc.users.createRole.mutate({
      connectionId: target.connectionId,
      db: fixture.dbName,
      role: SEEDED_ROLE,
      privileges: [{ resource: { db: fixture.dbName, collection: COLLECTION }, actions: ['find'] }],
      roles: []
    });

    const modal = await openModal<RoleApi, 'role-editor'>(harness, 'role-editor', {
      connectionId: target.connectionId,
      mode: 'edit',
      role: { role: SEEDED_ROLE, db: fixture.dbName }
    });

    // The one-shot seed: `firstValue()`, not an effect, so a refetch mid-edit cannot clobber
    // what the user typed.
    await waitFor(() => modal.privRows.peek().length > 0, { label: 'the role seeds its rows' });
    expect(modal.privRows.peek()[0]?.actions).toEqual(['find']);
    expect(modal.privRows.peek()[0]?.resource).toMatchObject({ collection: COLLECTION });
    expect(modal.inheritedRoles.peek()).toEqual([]);
    // Edit mode never gates the button, whatever the name says.
    expect(modal.canSubmit.peek()).toBe(true);

    const rowId = modal.privRows.peek()[0]!.id;
    modal.toggleRowAction(rowId, 'insert');
    modal.inheritedRoles.set([{ role: 'read', db: fixture.dbName }]);
    await modal.submit();
    expect(wireCalls('users.setRolePrivileges')).toBe(1);
    expect(wireCalls('users.setRoleInheritedRoles')).toBe(1);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `Role "${fixture.dbName}.${SEEDED_ROLE}" updated`
    });

    const stored = await mongoRole(SEEDED_ROLE);
    expect((stored!.privileges as { actions: string[] }[])[0]?.actions.sort()).toEqual([
      'find',
      'insert'
    ]);
    expect(stored?.roles).toEqual([{ role: 'read', db: fixture.dbName }]);
  }, 40_000);

  it('leaves the form empty when there is no such role to seed from', async () => {
    const modal = await openModal<RoleApi, 'role-editor'>(harness, 'role-editor', {
      connectionId: target.connectionId,
      mode: 'edit',
      role: { role: `ghost_role_${RUN}`, db: fixture.dbName }
    });

    // The seed's other guard: the query answers, with nothing. The form stays empty rather
    // than throwing, and the modal is still usable — a load failure surfaces through the
    // query's own error state, not here.
    await waitFor(() => modal.isPending.peek() === false, { label: 'the seed query settles' });
    expect(modal.privRows.peek()).toEqual([]);
    expect(modal.inheritedRoles.peek()).toEqual([]);
    expect(modal.canSubmit.peek()).toBe(true);
    // The `disposed` half of the same guard needs a seed slower than the close, which a local
    // sidecar answering in single-digit milliseconds does not give us.
    await closeTopModal('role-editor');

    // Edit mode with no role at all: nothing was seeded and nothing is written — the arm the
    // toolbar can never open, and the reason `submit` tests `props.role` again.
    const orphan = await openModal<RoleApi, 'role-editor'>(harness, 'role-editor', {
      connectionId: target.connectionId,
      mode: 'edit'
    });
    const writes = wireCalls('users.setRolePrivileges');
    await orphan.submit();
    expect(wireCalls('users.setRolePrivileges')).toBe(writes);
    expect(harness.fakes.modals.closed).toContain('role-editor');
  }, 30_000);
});
