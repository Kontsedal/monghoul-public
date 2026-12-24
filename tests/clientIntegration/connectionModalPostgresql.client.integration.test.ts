/**
 * The connection modal's PostgreSQL form through the real sidecar. The shell opens as the
 * sidebar's Add opens it, the Database type switches to PostgreSQL, and the form tests and saves
 * against the PostgreSQL fixture. Edit opens the saved profile, tests with the stored password and
 * saves a new revision.
 *
 * Every sidecar build registers PostgreSQL. Needs the PostgreSQL fixture
 * (`bun run test:postgres:up`) and `bun run test:client:integration`.
 * With `MONGHOUL_PG_REQUIRED=1`, as CI sets it, a fixture that is not up fails the file; without
 * it the file skips.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { connectionModalShellController } from '@renderer/features/modals/system/connectionModal/connectionModalShell.controller';
import type { postgresqlFormController } from '@renderer/features/modals/system/connectionModal/postgresql/postgresqlForm.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installModalCatalog,
  openModal,
  resetModalCatalog
} from '@tests/clientIntegration/modalCatalog';
import {
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type ShellApi = CtrlApi<typeof connectionModalShellController>;
type FormApi = CtrlApi<typeof postgresqlFormController>;

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let harness: IntegrationHarness;

beforeAll(async () => {
  if (!up) return;
  await installModalCatalog();
  harness = await createIntegrationHarness();
  await waitFor(() => harness.root.api.isConnectionsLoading.peek() === false, {
    label: 'connections load'
  });
}, 180_000);

afterAll(async () => {
  if (!up) return;
  harness.fakes.deps.modals?.closeAll();
  await harness.dispose();
  await stopSharedSidecar();
  resetModalCatalog();
});

/** Fills General with the fixture's PostgreSQL 18 server and the reader role, TLS off. */
function fillFixture(form: FormApi, name: string, password: string = READER.password): void {
  form.update({
    name,
    host: fixtureHost(),
    port: String(FIXTURE_SERVERS.pg18.port),
    database: FIXTURE_DATABASE,
    username: READER.user,
    password,
    tlsMode: 'disable',
    tlsModeChosen: true
  });
}

/** Opens Add and switches the Database type to PostgreSQL, as a user does. */
async function openAddPostgresql(): Promise<{ shell: ShellApi; form: FormApi }> {
  const shell = await openModal<ShellApi, 'add-connection'>(harness, 'add-connection', {
    mode: 'add'
  });
  await waitFor(() => shell.choices.peek().some((choice) => choice.id === 'postgresql'), {
    label: 'the engines this build registers'
  });
  await shell.changeDatabaseType('postgresql');
  await waitFor(() => shell.postgresqlForm.peek() !== null, { label: 'the PostgreSQL form' });
  return { shell, form: shell.postgresqlForm.peek() as FormApi };
}

async function closed(): Promise<void> {
  await waitFor(() => harness.root.api.modal.api.peek() === null, { label: 'the modal closing' });
}

const unique = (name: string) => `${name}-${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!up)('the PostgreSQL form on the real sidecar', () => {
  it('Add lists both engines, tests the draft and saves a PostgreSQL profile', async () => {
    const { shell, form } = await openAddPostgresql();
    expect(shell.showDatabaseType.peek()).toBe(true);
    expect(shell.mongoForm.peek()).toBeNull();
    const name = unique('pg-add');
    fillFixture(form, name);

    await form.testConnection();
    const state = form.testState.peek();
    expect(state.status).toBe('succeeded');
    if (state.status !== 'succeeded') throw new Error('the test failed');
    expect(state.serverVersion).toMatch(/^18\./);
    expect(state.database).toBe(FIXTURE_DATABASE);

    await form.submit();
    await closed();
    expect(harness.fakes.modals.closed).toContain('add-connection');
    const row = (await harness.trpc.providerProfiles.list.query()).find((r) => r.name === name);
    expect(row?.providerId).toBe('postgresql');
    const view = await harness.trpc.providerProfiles.get.query({ connectionId: row!.id });
    if (view.availability !== 'available' || view.providerId !== 'postgresql')
      throw new Error('the profile is not an available PostgreSQL profile');
    expect(view.config).toMatchObject({
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port,
      database: FIXTURE_DATABASE,
      username: READER.user,
      tls: { mode: 'disable' }
    });
    expect(view.secrets.password).toBe('stored');
  }, 60_000);

  it('a wrong password fails the test with the server message and saves nothing', async () => {
    const { form } = await openAddPostgresql();
    const name = unique('pg-wrong');
    fillFixture(form, name, 'not-the-password');

    await form.testConnection();
    const state = form.testState.peek();
    expect(state.status).toBe('failed');
    if (state.status !== 'failed') throw new Error('the test passed');
    expect(state.message).toMatch(/password/i);
    expect(state.message).not.toContain('not-the-password');
    const rows = await harness.trpc.providerProfiles.list.query();
    expect(rows.some((r) => r.name === name)).toBe(false);
    harness.fakes.deps.modals?.closeAll();
    await closed();
  }, 60_000);

  it('Edit opens the saved profile, tests with the stored password and saves a new revision', async () => {
    const { form: add } = await openAddPostgresql();
    const name = unique('pg-edit');
    fillFixture(add, name);
    await add.submit();
    await closed();
    const row = (await harness.trpc.providerProfiles.list.query()).find((r) => r.name === name);
    const profile = await harness.trpc.providerProfiles.get.query({ connectionId: row!.id });
    if (profile.availability !== 'available' || profile.providerId !== 'postgresql')
      throw new Error('the profile is not an available PostgreSQL profile');

    const shell = await openModal<ShellApi, 'edit-connection'>(harness, 'edit-connection', {
      mode: 'edit',
      profile
    });
    await waitFor(() => shell.postgresqlForm.peek() !== null, { label: 'the PostgreSQL form' });
    const edit = shell.postgresqlForm.peek() as FormApi;
    expect(shell.databaseType.peek()).toBe('postgresql');
    expect(edit.draft.peek()).toMatchObject({ name, password: '', username: READER.user });
    expect(edit.secrets.peek().password).toBe('stored');

    // An empty password box keeps the stored one, and the Test reads it on the server.
    await edit.testConnection();
    expect(edit.testState.peek().status).toBe('succeeded');

    edit.update({ resultCap: '250' });
    await edit.submit();
    await closed();
    const after = await harness.trpc.providerProfiles.get.query({ connectionId: row!.id });
    if (after.availability !== 'available' || after.providerId !== 'postgresql')
      throw new Error('the profile is not an available PostgreSQL profile');
    expect(after.configRevision).toBe(profile.configRevision + 1);
    expect(after.config.resultCap).toBe(250);
    expect(after.secrets.password).toBe('stored');
  }, 60_000);
});
